use bliss_audio::decoder::{Decoder as DecoderTrait, DefaultDecoder as Decoder};
use serde::Serialize;
use std::env;
use std::fs;
use std::io::{self, BufRead, Write};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
struct SonicFeatures {
    v: [f32; 8],
    bpm: f32,
    lufs: f32,
}

#[derive(Serialize)]
struct SonicOutput {
    path: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    sonic_dna: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sonic_zorder: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    features: Option<SonicFeatures>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn norm01(x: f32) -> f32 {
    if !x.is_finite() {
        return 0.5;
    }
    ((x + 1.0) * 0.5).clamp(0.0, 1.0)
}

fn round4(x: f32) -> f32 {
    (x * 10000.0).round() / 10000.0
}

fn map_analysis_to_features(a: &[f32]) -> ([f32; 8], f32, f32) {
    let get = |idx: usize| -> f32 { norm01(*a.get(idx).unwrap_or(&0.0)) };

    let tempo = get(0);
    let zcr = get(1);
    let centroid = get(2);
    let std_centroid = get(3);
    let rolloff = get(4);
    let std_rolloff = get(5);
    let flatness = get(6);
    let mean_loudness = get(8);
    let std_loudness = get(9);

    let mut chroma_sum = 0.0f32;
    let mut chroma_count = 0usize;
    for idx in 10..20 {
        if let Some(val) = a.get(idx) {
            chroma_sum += norm01(*val);
            chroma_count += 1;
        }
    }
    let chroma_mean = if chroma_count > 0 {
        chroma_sum / (chroma_count as f32)
    } else {
        0.5
    };

    let energy = (mean_loudness * 0.65 + rolloff * 0.35).clamp(0.0, 1.0);
    let grit = (zcr * 0.55 + flatness * 0.45).clamp(0.0, 1.0);
    let brightness = (centroid * 0.70 + rolloff * 0.30).clamp(0.0, 1.0);
    let low_end = ((1.0 - centroid) * 0.50 + mean_loudness * 0.50).clamp(0.0, 1.0);
    let dynamics = (std_loudness * 0.65 + std_centroid * 0.35).clamp(0.0, 1.0);
    let harmony = chroma_mean.clamp(0.0, 1.0);
    let rhythm = (tempo * 0.45 + zcr * 0.30 + std_rolloff * 0.25).clamp(0.0, 1.0);

    let v = [
        round4(energy),
        round4(tempo),
        round4(grit),
        round4(brightness),
        round4(low_end),
        round4(dynamics),
        round4(harmony),
        round4(rhythm),
    ];

    let bpm = ((60.0 + tempo * 140.0) * 10.0).round() / 10.0;
    let lufs = ((-28.0 + mean_loudness * 22.0) * 100.0).round() / 100.0;

    (v, bpm, lufs)
}

fn encode_dna_and_zorder(v: &[f32; 8]) -> (String, u32) {
    let mut nibbles = [0u32; 8];
    let mut hex = String::with_capacity(8);
    for (i, val) in v.iter().enumerate() {
        let q = ((val.clamp(0.0, 1.0) * 15.0).round() as u32).min(15);
        nibbles[i] = q;
        hex.push(char::from_digit(q, 16).unwrap_or('0').to_ascii_uppercase());
    }

    let mut zorder: u32 = 0;
    for b in 0..4u32 {
        for (d, nib) in nibbles.iter().enumerate() {
            let bit = (nib >> b) & 1;
            let shift = b * 8 + (7 - (d as u32));
            zorder |= bit << shift;
        }
    }

    (hex, zorder)
}

struct TempFileGuard(std::path::PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn transcode_to_temp_wav(trimmed: &str) -> Result<TempFileGuard, String> {
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = env::temp_dir().join(format!("rtunes-sonic-{}-{}.wav", std::process::id(), seq));
    let guard = TempFileGuard(tmp_path.clone());
    let ffmpeg_bin = env::var("FFMPEG_BIN").unwrap_or_else(|_| "ffmpeg".to_string());
    let output = Command::new(&ffmpeg_bin)
        .arg("-nostdin")
        .arg("-v")
        .arg("error")
        .arg("-y")
        .arg("-i")
        .arg(trimmed)
        .arg("-vn")
        .arg("-ac")
        .arg("1")
        .arg("-ar")
        .arg("22050")
        .arg("-f")
        .arg("wav")
        .arg(&tmp_path)
        .output()
        .map_err(|e| format!("ffmpeg spawn failed ({}): {}", ffmpeg_bin, e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("ffmpeg exited with status {}", output.status)
        } else {
            stderr
        });
    }
    Ok(guard)
}

fn analyze_file(file_path: &str) -> SonicOutput {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return SonicOutput {
            path: file_path.to_string(),
            ok: false,
            sonic_dna: None,
            sonic_zorder: None,
            features: None,
            error: Some("Empty path".to_string()),
        };
    }

    let primary_res = Decoder::song_from_path(trimmed);
    let final_res = match primary_res {
        Ok(song) => Ok(song),
        Err(primary_err) => match transcode_to_temp_wav(trimmed) {
            Ok(guard) => Decoder::song_from_path(&guard.0)
                .map_err(|wav_err| format!("{} | ffmpeg WAV fallback failed: {}", primary_err, wav_err)),
            Err(ff_err) => Err(format!("{} | ffmpeg fallback failed: {}", primary_err, ff_err)),
        },
    };

    match final_res {
        Ok(song) => {
            let vec = song.analysis.as_vec();
            let (v, bpm, lufs) = map_analysis_to_features(&vec);
            let (sonic_dna, sonic_zorder) = encode_dna_and_zorder(&v);
            SonicOutput {
                path: trimmed.to_string(),
                ok: true,
                sonic_dna: Some(sonic_dna),
                sonic_zorder: Some(sonic_zorder),
                features: Some(SonicFeatures { v, bpm, lufs }),
                error: None,
            }
        }
        Err(err) => SonicOutput {
            path: trimmed.to_string(),
            ok: false,
            sonic_dna: None,
            sonic_zorder: None,
            features: None,
            error: Some(err),
        },
    }
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.iter().any(|a| a == "--batch-stdin") {
        let stdin = io::stdin();
        let mut stdout = io::stdout().lock();
        for line in stdin.lock().lines() {
            let Ok(path) = line else {
                break;
            };
            let trimmed = path.trim();
            if trimmed.is_empty() {
                continue;
            }
            let out = analyze_file(trimmed);
            if let Ok(json) = serde_json::to_string(&out) {
                let _ = writeln!(stdout, "{}", json);
                let _ = stdout.flush();
            }
        }
        return;
    }

    if let Some(target) = args.first() {
        let out = analyze_file(target);
        if let Ok(json) = serde_json::to_string(&out) {
            println!("{}", json);
        }
        if !out.ok {
            std::process::exit(1);
        }
        return;
    }

    eprintln!("Usage: rtunes-sonic <filePath> | rtunes-sonic --batch-stdin");
    std::process::exit(2);
}
