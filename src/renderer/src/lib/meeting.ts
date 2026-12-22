import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg } from './api';
import { useMesaEvent } from './hooks';
import { toast } from './toast';
import type { MeetingDetail, MeetingEvent, StreamChunkEvent } from './types';

function upsert(events: MeetingEvent[], ev: MeetingEvent): MeetingEvent[] {
  const i = events.findIndex((e) => e.id === ev.id);
  if (i < 0) return [...events, ev];
  const next = events.slice();
  next[i] = ev;
  return next;
}

export function useMeetingDetail(id: string | null): {
  detail: MeetingDetail | null;
  reload: () => Promise<void>;
  liveStreams: Record<string, StreamChunkEvent>;
} {
  const [detail, setDetail] = useState<MeetingDetail | null>(null);
  const [liveStreams, setLiveStreams] = useState<Record<string, StreamChunkEvent>>({});
  const idRef = useRef(id);
  idRef.current = id;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stateVersionRef = useRef<Record<string, number>>({});

  const reload = useCallback(async () => {
    const cur = idRef.current;
    if (!cur) return;
    try {
      const d = await api().getMeeting(cur);
      if (idRef.current === cur) {
        const ver = typeof d.stateVersion === 'number'
          ? d.stateVersion
          : d.meeting.stateVersion;
        if (typeof ver === 'number') {
          stateVersionRef.current[cur] = ver;
        }
        setDetail(d);
      }
    } catch (e) {
      toast.error(errMsg(e));
    }
  }, []);

  useEffect(() => {
    setDetail(null);
    setLiveStreams({});
    if (id) void reload();
  }, [id, reload]);

  useEffect(() => () => clearTimeout(timer.current), []);

  useMesaEvent('meeting:event', ({ meetingId, event, stateVersion }) => {
    if (meetingId !== idRef.current) return;
    if (typeof stateVersion === 'number') {
      const last = stateVersionRef.current[meetingId];
      if (typeof last === 'number' && stateVersion > last + 1) {
        clearTimeout(timer.current);
        void reload();
      } else if (last === undefined || stateVersion > last) {
        stateVersionRef.current[meetingId] = stateVersion;
      }
    }
    if (event.type === 'turn') {
      setLiveStreams((prev) => {
        if (!(event.id in prev)) return prev;
        const next = { ...prev };
        delete next[event.id];
        return next;
      });
    }
    setDetail((d) => (d ? { ...d, events: upsert(d.events, event) } : d));
  });

  useMesaEvent('meeting:stream', (ev) => {
    if (ev.meetingId !== idRef.current) return;
    setLiveStreams((prev) => {
      if (ev.done) {
        if (!(ev.turnId in prev)) return prev;
        const next = { ...prev };
        delete next[ev.turnId];
        return next;
      }
      return { ...prev, [ev.turnId]: ev };
    });
  });

  useMesaEvent('meeting:run', (run) => {
    if (run.meetingId !== idRef.current) return;
    setDetail((d) => (d ? { ...d, run } : d));
  });

  useMesaEvent('meeting:changed', ({ meetingId, stateVersion }) => {
    if (meetingId !== idRef.current) return;
    if (typeof stateVersion === 'number') {
      const last = stateVersionRef.current[meetingId];
      if (typeof last === 'number' && stateVersion > last + 1) {
        clearTimeout(timer.current);
        void reload();
        return;
      }
      if (last === undefined || stateVersion > last) {
        stateVersionRef.current[meetingId] = stateVersion;
      }
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void reload(), 150);
  });

  return { detail: detail && detail.meeting.id === id ? detail : null, reload, liveStreams };
}
