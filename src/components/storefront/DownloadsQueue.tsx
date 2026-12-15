import React from 'react';
import { RefreshCw } from 'lucide-react';
import { ArrQueueItem } from '../../types';
import { formatBytes } from '../../bridge';
import { AquaButton } from '../AquaPrimitives';

export const DownloadsQueueView: React.FC<{
  queue: ArrQueueItem[];
  onRefresh: () => void;
}> = ({ queue, onRefresh }) => {
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', background: '#ffffff', overflow: 'hidden' }}>
      <div
        style={{
          height: 36,
          padding: '0 16px',
          background: 'linear-gradient(180deg, #f3f5f9 0%, #d8dfe9 100%)',
          borderBottom: '1px solid #9aa4b4',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <strong>Active Downloads</strong>
        <AquaButton onClick={onRefresh}>
          <RefreshCw size={12} /> Refresh
        </AquaButton>
      </div>

      <div className="rtunes-table-container">
        <table className="rtunes-table">
          <thead>
            <tr>
              <th style={{ width: 90 }}>Type</th>
              <th>Title</th>
              <th style={{ width: 110 }}>Status</th>
              <th style={{ width: 200 }}>Progress</th>
              <th style={{ width: 120 }}>Remaining</th>
              <th style={{ width: 100 }}>Time Left</th>
              <th style={{ width: 110 }}>Format</th>
            </tr>
          </thead>
          <tbody>
            {queue.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: 32, color: '#64748b' }}>
                  No active downloads.
                </td>
              </tr>
            ) : (
              queue.map((item) => (
                <tr key={item.id}>
                  <td>
                    <span
                      style={{
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        fontSize: 10,
                        padding: '1px 6px',
                        borderRadius: 4,
                        background:
                          item.service === 'lidarr'
                            ? '#dcfce7'
                            : item.service === 'radarr'
                            ? '#fef3c7'
                            : item.service === 'chaptarr'
                            ? '#ffedd5'
                            : item.service === 'audiobookshelf'
                            ? '#f3e8ff'
                            : '#dbeafe',
                        color: '#1e293b',
                      }}
                    >
                      {item.service === 'lidarr'
                        ? 'Music'
                        : item.service === 'radarr'
                        ? 'Movie'
                        : item.service === 'chaptarr'
                        ? 'Book'
                        : item.service === 'audiobookshelf'
                        ? 'Audiobook'
                        : 'TV'}
                    </span>
                  </td>
                  <td style={{ fontWeight: 600 }}>{item.title}</td>
                  <td>{item.status}</td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <div
                        style={{
                          flex: 1,
                          height: 8,
                          background: '#e2e8f0',
                          borderRadius: 4,
                          overflow: 'hidden',
                          border: '1px solid #94a3b8',
                        }}
                      >
                        <div
                          style={{
                            width: `${item.progressPercent}%`,
                            height: '100%',
                            background: 'linear-gradient(90deg, #2563eb, #60a5fa)',
                          }}
                        />
                      </div>
                      <span style={{ fontSize: 10.5, fontFamily: 'var(--font-mono)' }}>
                        {item.progressPercent}%
                      </span>
                    </div>
                  </td>
                  <td>
                    {formatBytes(item.sizeLeftBytes)} / {formatBytes(item.sizeBytes)}
                  </td>
                  <td style={{ fontFamily: 'var(--font-mono)' }}>{item.timeleft}</td>
                  <td>{item.quality}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
