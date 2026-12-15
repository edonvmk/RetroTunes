import { useState, useMemo, useRef, useEffect } from 'react';
import { invokeRpc } from '../bridge';
import type {
  AppSettings,
  ArrQueueItem,
  AudiobookRow,
  BookRow,
  CacheStats,
  DeviceInfo,
  PhotoRow,
  PlaylistRow,
  TrackRow,
  VideoRow,
} from '../types';

const TRACK_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export interface UseLibraryDataOptions {
  navKind: string;
  coverFlowIndex: number;
  viewMode: 'coverflow' | 'list' | 'grid';
  settings: AppSettings | null;
  isRemoteClientMode: boolean;
}

export function useLibraryData({
  navKind,
  coverFlowIndex,
  viewMode,
  settings,
  isRemoteClientMode,
}: UseLibraryDataOptions) {
  const [searchQuery, setSearchQuery] = useState('');
  const searchQueryRef = useRef('');
  useEffect(() => {
    searchQueryRef.current = searchQuery;
  }, [searchQuery]);

  const [libraryAvailabilityFilter, setLibraryAvailabilityFilter] = useState<'all' | 'cached'>('all');
  const [tracks, setTracks] = useState<TrackRow[]>([]);
  const [videos, setVideos] = useState<VideoRow[]>([]);
  const [books, setBooks] = useState<BookRow[]>([]);
  const [audiobooks, setAudiobooks] = useState<AudiobookRow[]>([]);
  const [photos, setPhotos] = useState<PhotoRow[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistRow[]>([]);
  const [playlistTracks, setPlaylistTracks] = useState<TrackRow[]>([]);
  const [playlistVideos, setPlaylistVideos] = useState<VideoRow[]>([]);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [arrQueue, setArrQueue] = useState<ArrQueueItem[]>([]);

  const [selectedGenre, setSelectedGenre] = useState<string>('All');
  const [selectedArtist, setSelectedArtist] = useState<string>('All');
  const [selectedAlbum, setSelectedAlbum] = useState<string>('All');
  const [sortCol, setSortCol] = useState<keyof TrackRow>('artist');
  const [sortAsc, setSortAsc] = useState<boolean>(true);

  const playlistPositionMap = useMemo(() => {
    const map = new Map<number, number>();
    playlistTracks.forEach((t, idx) => map.set(t.id, idx));
    return map;
  }, [playlistTracks]);

  const baseTrackList = navKind === 'playlist' ? playlistTracks : tracks;

  const genres = useMemo(() => {
    const s = new Set<string>();
    for (const t of baseTrackList) {
      if (t.genre) s.add(t.genre);
    }
    return ['All', ...Array.from(s).sort()];
  }, [baseTrackList]);

  const artists = useMemo(() => {
    const s = new Set<string>();
    for (const t of baseTrackList) {
      if (selectedGenre !== 'All' && t.genre !== selectedGenre) continue;
      if (t.artist) s.add(t.artist);
    }
    return ['All', ...Array.from(s).sort()];
  }, [baseTrackList, selectedGenre]);

  const albums = useMemo(() => {
    const s = new Set<string>();
    for (const t of baseTrackList) {
      if (selectedGenre !== 'All' && t.genre !== selectedGenre) continue;
      if (selectedArtist !== 'All' && t.artist !== selectedArtist) continue;
      if (t.album) s.add(t.album);
    }
    return ['All', ...Array.from(s).sort()];
  }, [baseTrackList, selectedGenre, selectedArtist]);

  const distinctAlbums = useMemo(() => {
    const map = new Map<
      string,
      {
        album: string;
        artist: string;
        year: number | null;
        coverArtPath: string | null;
        tracks: TrackRow[];
      }
    >();
    for (const t of baseTrackList) {
      const key = `${t.artist}___${t.album}`;
      const existing = map.get(key);
      if (existing) {
        existing.tracks.push(t);
        if (!existing.coverArtPath && t.cover_art_path) {
          existing.coverArtPath = t.cover_art_path;
        }
      } else {
        map.set(key, {
          album: t.album,
          artist: t.artist,
          year: t.year,
          coverArtPath: t.cover_art_path,
          tracks: [t],
        });
      }
    }
    return Array.from(map.values());
  }, [baseTrackList]);

  // On-demand hydration when user focuses an album in Cover Flow (local library only)
  useEffect(() => {
    if (!settings || isRemoteClientMode) return;
    const activeAlbum = distinctAlbums[coverFlowIndex];
    if (activeAlbum && activeAlbum.tracks.some((t) => !t.metadata_loaded)) {
      const timer = setTimeout(async () => {
        const hydratedRows = await invokeRpc<TrackRow[]>(
          'tracks:hydrateAlbum',
          activeAlbum.artist,
          activeAlbum.album
        );
        if (!Array.isArray(hydratedRows) || hydratedRows.length === 0) return;
        const byId = new Map(hydratedRows.map((r) => [r.id, r]));
        setTracks((prev) => prev.map((t) => byId.get(t.id) || t));
      }, 180);
      return () => clearTimeout(timer);
    }
  }, [coverFlowIndex, distinctAlbums.length, settings, isRemoteClientMode]);

  const groupedTvShows = useMemo(() => {
    const map = new Map<
      string,
      {
        showName: string;
        posterPath: string | null;
        year: number | null;
        seasons: Map<number, VideoRow[]>;
        allEpisodes: VideoRow[];
      }
    >();
    for (const v of videos) {
      if (v.type !== 'tv') continue;
      if (libraryAvailabilityFilter === 'cached' && !v.is_transcoded) continue;
      const cleanShow = (v.show_name || 'Unknown Show').replace(/^Star Wars\s*-\s*/i, '').trim();
      let entry = map.get(cleanShow);
      if (!entry) {
        entry = {
          showName: cleanShow,
          posterPath: v.poster_path || null,
          year: v.year || null,
          seasons: new Map(),
          allEpisodes: [],
        };
        map.set(cleanShow, entry);
      }
      if (!entry.posterPath && v.poster_path) entry.posterPath = v.poster_path;
      if (!entry.year && v.year) entry.year = v.year;
      const sNum = v.season !== null && v.season !== undefined ? v.season : 1;
      if (!entry.seasons.has(sNum)) entry.seasons.set(sNum, []);
      entry.seasons.get(sNum)!.push(v);
      entry.allEpisodes.push(v);
    }
    return Array.from(map.values()).sort((a, b) => a.showName.localeCompare(b.showName));
  }, [videos, libraryAvailabilityFilter]);

  const filteredTracks = useMemo(() => {
    let list =
      libraryAvailabilityFilter === 'cached'
        ? baseTrackList.filter((t) => Boolean(t.local_cache_path && t.local_cache_path.trim()))
        : baseTrackList;
    if (viewMode === 'list') {
      if (selectedGenre !== 'All' || selectedArtist !== 'All' || selectedAlbum !== 'All') {
        list = list.filter(
          (t) =>
            (selectedGenre === 'All' || t.genre === selectedGenre) &&
            (selectedArtist === 'All' || t.artist === selectedArtist) &&
            (selectedAlbum === 'All' || t.album === selectedAlbum)
        );
      }
    }

    if (sortCol === 'artist' && sortAsc) {
      return list;
    }

    const sorted = [...list];
    if (navKind === 'playlist' && sortCol === 'track_num') {
      sorted.sort((a, b) => {
        const pa = playlistPositionMap.get(a.id) ?? 0;
        const pb = playlistPositionMap.get(b.id) ?? 0;
        return sortAsc ? pa - pb : pb - pa;
      });
      return sorted;
    }

    sorted.sort((a, b) => {
      const va = a[sortCol];
      const vb = b[sortCol];
      if (va === vb) return (a.track_num || 0) - (b.track_num || 0);
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      const cmp =
        typeof va === 'number' && typeof vb === 'number'
          ? va - vb
          : TRACK_COLLATOR.compare(String(va), String(vb));
      return sortAsc ? cmp : -cmp;
    });

    return sorted;
  }, [
    baseTrackList,
    libraryAvailabilityFilter,
    navKind,
    viewMode,
    selectedGenre,
    selectedArtist,
    selectedAlbum,
    sortCol,
    sortAsc,
    playlistPositionMap,
  ]);

  const filteredTrackIndexMap = useMemo(() => {
    const map = new Map<number, number>();
    filteredTracks.forEach((t, i) => map.set(t.id, i));
    return map;
  }, [filteredTracks]);

  const { totalBytes, totalDurationSec } = useMemo(() => {
    let bytes = 0;
    let secs = 0;
    for (let i = 0; i < filteredTracks.length; i++) {
      bytes += filteredTracks[i].file_size || 0;
      secs += filteredTracks[i].duration || 0;
    }
    return { totalBytes: bytes, totalDurationSec: secs };
  }, [filteredTracks]);

  const { movieCount, musicVideoCount } = useMemo(() => {
    let movies = 0;
    let mvs = 0;
    for (let i = 0; i < videos.length; i++) {
      if (videos[i].type === 'movie') movies++;
      else if (videos[i].type === 'music_video') mvs++;
    }
    return { movieCount: movies, musicVideoCount: mvs };
  }, [videos]);

  return {
    searchQuery,
    setSearchQuery,
    searchQueryRef,
    libraryAvailabilityFilter,
    setLibraryAvailabilityFilter,
    tracks,
    setTracks,
    videos,
    setVideos,
    books,
    setBooks,
    audiobooks,
    setAudiobooks,
    photos,
    setPhotos,
    playlists,
    setPlaylists,
    playlistTracks,
    setPlaylistTracks,
    playlistVideos,
    setPlaylistVideos,
    devices,
    setDevices,
    cacheStats,
    setCacheStats,
    arrQueue,
    setArrQueue,
    selectedGenre,
    setSelectedGenre,
    selectedArtist,
    setSelectedArtist,
    selectedAlbum,
    setSelectedAlbum,
    sortCol,
    setSortCol,
    sortAsc,
    setSortAsc,
    playlistPositionMap,
    baseTrackList,
    genres,
    artists,
    albums,
    distinctAlbums,
    groupedTvShows,
    filteredTracks,
    filteredTrackIndexMap,
    totalBytes,
    totalDurationSec,
    movieCount,
    musicVideoCount,
  };
}
