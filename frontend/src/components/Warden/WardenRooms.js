import React, { useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';
import { API_BASE_URL } from '../../api/config';

const API_URL = API_BASE_URL;

function WardenRooms({ token }) {
  const [rooms, setRooms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filterMode, setFilterMode] = useState('all');

  const fetchRooms = useCallback(async () => {
    try {
      const response = await axios.get(`${API_URL}/warden/rooms`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setRooms(response.data || []);
    } catch (error) {
      console.error('Error:', error);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    fetchRooms();
  }, [fetchRooms]);

  const sortedRooms = useMemo(
    () => [...rooms].sort((a, b) => (a.roomNumber || 0) - (b.roomNumber || 0)),
    [rooms]
  );

  const stats = useMemo(() => {
    let fullCount = 0;
    let partialCount = 0;
    let emptyRoomsCount = 0;
    let vacantRoomsCount = 0;
    let totalSeats = 0;
    let filledSeats = 0;
    let emptySeats = 0;

    for (const r of sortedRooms) {
      const cap = Number(r.capacity) || 2;
      const filled = r.students?.length || 0;
      const free = Math.max(0, cap - filled);

      totalSeats += cap;
      filledSeats += filled;
      emptySeats += free;

      if (filled >= cap) {
        fullCount += 1;
      } else {
        vacantRoomsCount += 1;
        if (filled > 0) partialCount += 1;
        else emptyRoomsCount += 1;
      }
    }

    return {
      fullCount,
      partialCount,
      emptyRoomsCount,
      vacantRoomsCount,
      totalSeats,
      filledSeats,
      emptySeats
    };
  }, [sortedRooms]);

  const displayedRooms = useMemo(() => {
    if (filterMode === 'vacant') {
      return sortedRooms.filter((r) => (r.students?.length || 0) < (Number(r.capacity) || 2));
    }
    if (filterMode === 'occupied') {
      return sortedRooms.filter((r) => (r.students?.length || 0) >= (Number(r.capacity) || 2));
    }
    return sortedRooms;
  }, [sortedRooms, filterMode]);

  if (loading) return <div className="loading">Loading rooms...</div>;

  return (
    <div className="rooms-container">
      <div className="summary-cards">
        <div className="card">
          <h4>Total Rooms</h4>
          <p className="count">{sortedRooms.length}</p>
          <span className="card-subtext">{stats.filledSeats}/{stats.totalSeats} seats filled</span>
        </div>
        <div className="card occupied">
          <h4>Fully Occupied</h4>
          <p className="count">{stats.fullCount}</p>
          <span className="card-subtext">
            {stats.partialCount > 0 ? `${stats.partialCount} partially occupied` : 'All seats full'}
          </span>
        </div>
        <div className="card vacant">
          <h4>Vacant</h4>
          <p className="count">{stats.vacantRoomsCount}</p>
          <span className="card-subtext">
            {stats.emptySeats} empty seat{stats.emptySeats === 1 ? '' : 's'} available
          </span>
        </div>
      </div>

      <div className="month-pills" style={{ marginBottom: '20px' }} role="tablist" aria-label="Filter rooms by availability">
        <button
          type="button"
          className={`month-pill ${filterMode === 'all' ? 'active' : ''}`}
          onClick={() => setFilterMode('all')}
        >
          All Rooms <span className="month-pill-badge">{sortedRooms.length}</span>
        </button>
        <button
          type="button"
          className={`month-pill ${filterMode === 'vacant' ? 'active' : ''}`}
          onClick={() => setFilterMode('vacant')}
        >
          Vacant / Seats Available <span className="month-pill-badge">{stats.vacantRoomsCount}</span>
        </button>
        <button
          type="button"
          className={`month-pill ${filterMode === 'occupied' ? 'active' : ''}`}
          onClick={() => setFilterMode('occupied')}
        >
          Full <span className="month-pill-badge">{stats.fullCount}</span>
        </button>
      </div>

      <table className="data-table">
        <thead>
          <tr>
            <th>Room No.</th>
            <th>Capacity</th>
            <th>Occupied</th>
            <th>Status</th>
            <th>Students</th>
          </tr>
        </thead>
        <tbody>
          {displayedRooms.length > 0 ? (
            displayedRooms.map((room) => {
              const cap = Number(room.capacity) || 2;
              const filled = room.students?.length || 0;
              const free = Math.max(0, cap - filled);
              const isOverCapacity = filled > cap;
              const statusClass = filled >= cap ? 'occupied' : filled > 0 ? 'partially-occupied' : 'vacant';
              const statusLabel = filled >= cap
                ? '✓ Occupied'
                : filled > 0
                  ? `◐ ${free} Seat${free === 1 ? '' : 's'} Empty`
                  : '□ Vacant';

              return (
                <tr key={room._id}>
                  <td><strong>Room {room.roomNumber}</strong></td>
                  <td>{cap}</td>
                  <td style={{ color: isOverCapacity ? '#f87171' : 'inherit', fontWeight: isOverCapacity ? 'bold' : 'normal' }}>
                    {filled}/{cap} {isOverCapacity && '(Over Capacity)'}
                  </td>
                  <td><span className={`status ${statusClass}`}>{statusLabel}</span></td>
                  <td>{room.students.map((s) => s.name).join(', ') || 'No students'}</td>
                </tr>
              );
            })
          ) : (
            <tr><td colSpan="5" className="no-data">No rooms match this filter</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export default WardenRooms;
