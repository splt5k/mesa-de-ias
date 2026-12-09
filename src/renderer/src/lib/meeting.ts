import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg } from './api';
import { useMesaEvent } from './hooks';
import { toast } from './toast';
import type { MeetingDetail, MeetingEvent } from './types';

function upsert(events: MeetingEvent[], ev: MeetingEvent): MeetingEvent[] {
  const i = events.findIndex((e) => e.id === ev.id);
  if (i < 0) return [...events, ev];
  const next = events.slice();
  next[i] = ev;
  return next;
}

export function useMeetingDetail(id: string | null): { detail: MeetingDetail | null; reload: () => Promise<void> } {
  const [detail, setDetail] = useState<MeetingDetail | null>(null);
  const idRef = useRef(id);
  idRef.current = id;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const reload = useCallback(async () => {
    const cur = idRef.current;
    if (!cur) return;
    try {
      const d = await api().getMeeting(cur);
      if (idRef.current === cur) setDetail(d);
    } catch (e) {
      toast.error(errMsg(e));
    }
  }, []);

  useEffect(() => {
    setDetail(null);
    if (id) void reload();
  }, [id, reload]);

  useEffect(() => () => clearTimeout(timer.current), []);

  useMesaEvent('meeting:event', ({ meetingId, event }) => {
    if (meetingId !== idRef.current) return;
    setDetail((d) => (d ? { ...d, events: upsert(d.events, event) } : d));
  });
  useMesaEvent('meeting:run', (run) => {
    if (run.meetingId !== idRef.current) return;
    setDetail((d) => (d ? { ...d, run } : d));
  });
  useMesaEvent('meeting:changed', ({ meetingId }) => {
    if (meetingId !== idRef.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void reload(), 150);
  });

  return { detail: detail && detail.meeting.id === id ? detail : null, reload };
}
