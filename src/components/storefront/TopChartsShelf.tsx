import React from 'react';
import { DownloadCloud } from 'lucide-react';
import { ChartTrackItem, StoreCatalogItem } from '../../types';
import { AquaButton } from '../AquaPrimitives';

export type ChartSource = 'deezer' | 'lastfm' | 'theaudiodb' | 'library_relative';

export interface TopChartsShelfProps {
  chartSource: ChartSource;
  setChartSource: React.Dispatch<React.SetStateAction<ChartSource>>;
  chartItems: ChartTrackItem[];
  onRequestItem: (item: StoreCatalogItem) => void;
}

export const TopChartsShelf: React.FC<TopChartsShelfProps> = ({
  chartSource,
  setChartSource,
  chartItems,
  onRequestItem,
}) => {
  return (
    <div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 14,
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <strong style={{ fontSize: 15 }}>
            Multi-Source Top Charts & Artist-Relative Standouts
          </strong>
          <div style={{ fontSize: 11, color: '#475569' }}>
            Compare global charts from Deezer, Last.fm, and TheAudioDB alongside your Library Relative Standout tracks (<code>song_plays / MAX(artist_median_plays, 5)</code>).
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {[
            { id: 'deezer' as const, label: 'Deezer Top Chart' },
            { id: 'lastfm' as const, label: 'Last.fm Global Chart' },
            { id: 'theaudiodb' as const, label: 'TheAudioDB Loved' },
            { id: 'library_relative' as const, label: 'Library Standouts (Rel. Score)' },
          ].map((src) => (
            <AquaButton
              key={src.id}
              variant={chartSource === src.id ? 'primary' : 'default'}
              onClick={() => setChartSource(src.id)}
            >
              {src.label}
            </AquaButton>
          ))}
        </div>
      </div>

      <div className="epod-capacity-card" style={{ padding: 0, overflow: 'hidden' }}>
        <table className="rtunes-table" style={{ width: '100%' }}>
          <thead>
            <tr>
              <th style={{ width: 52 }}>Rank</th>
              <th>Song Title</th>
              <th>Artist</th>
              <th>Album</th>
              <th style={{ width: 110 }}>Metric / Plays</th>
              <th style={{ width: 95 }}>Rel. Score</th>
              <th style={{ width: 130 }}>Status / Action</th>
            </tr>
          </thead>
          <tbody>
            {chartItems.map((c) => (
              <tr key={`${c.source}-${c.rank}-${c.artist}-${c.title}`}>
                <td style={{ fontWeight: 700, color: '#1d4ed8' }}>#{c.rank}</td>
                <td style={{ fontWeight: 600 }}>{c.title}</td>
                <td>{c.artist}</td>
                <td style={{ color: '#475569' }}>{c.album}</td>
                <td style={{ fontFamily: 'var(--font-mono)' }}>
                  {c.playCount ? c.playCount.toLocaleString() : '—'}
                </td>
                <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: '#6d28d9' }}>
                  {c.relativeScore ? `${c.relativeScore.toFixed(2)}×` : '—'}
                </td>
                <td>
                  {c.alreadyInLibrary ? (
                    <span style={{ color: '#15803d', fontWeight: 700, fontSize: 11 }}>
                      ✓ In Library
                    </span>
                  ) : (
                    <AquaButton
                      variant="primary"
                      style={{ fontSize: 10.5, padding: '2px 8px' }}
                      onClick={() =>
                        onRequestItem({
                          id: `chart-${c.rank}-${c.artist}`,
                          mediaType: 'album',
                          title: c.album !== 'Single' ? c.album : c.title,
                          subtitle: c.artist,
                          year: null,
                          genre: 'Chart',
                          overview: `Requested from ${c.source.toUpperCase()} Chart (#${c.rank})`,
                          posterUrl: c.posterUrl || null,
                          foreignId: '',
                        })
                      }
                    >
                      <DownloadCloud size={11} /> Request in Lidarr
                    </AquaButton>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
