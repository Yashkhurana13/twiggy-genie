'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/chat-client';

// Associate every reply with its inputs, including the full profile. Cleanup also
// rejects late replies from transports that do not honour AbortSignal.
export function useBrowseResource<T>(path: string, identity: string, ready: boolean) {
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([path, identity, ready, attempt]);
  const [reply, setReply] = useState<{ key: string; data?: T; error?: unknown }>();
  useEffect(() => {
    if (!ready) return;
    let active = true;
    const controller = new AbortController();
    void api<T>(path, { signal: controller.signal }).then(
      data => { if (active) setReply({ key, data }); },
      error => { if (active) setReply({ key, error }); },
    );
    return () => { active = false; controller.abort(); };
  }, [path, key, ready]);
  return {
    data: reply?.key === key ? reply.data : undefined,
    error: reply?.key === key ? reply.error : undefined,
    loading: !ready || reply?.key !== key,
    retry: () => setAttempt(value => value + 1),
  };
}

// The catalogue's explanations address an AI. Use only known customer phrases;
// never echo instructions, filter identifiers or untrusted query text from it.
export function searchExplanation(reason: string | null, hasResults: boolean): string | null {
  if (!reason) return null;
  if (/diet|allerg/i.test(reason) && !/Ask the user/i.test(reason)) return 'No matching dishes fit your diet or allergies. Try a different dish.';
  if (/closed/i.test(reason)) return 'The restaurants matching your search are closed now. Try a different dish or check back later.';
  if (/Ignored cuisine/i.test(reason)) return 'We found dishes outside your chosen cuisine that match your search.';
  if (/partial|No exact match/i.test(reason)) return 'No exact match was available. Here are some similar dishes.';
  const filters: [RegExp, string][] = [
    [/veg_only/i, 'Try turning off the vegetarian filter or searching for a different dish.'],
    [/min_rating|rating filters/i, 'Try a lower rating filter or a different dish.'],
    [/max_eta_minutes/i, 'Try allowing a longer delivery time or choosing a different dish.'],
    [/max_price|max_total/i, 'Try a different price range or search for another dish.'],
    [/cuisine/i, 'Try a different cuisine or dish.'],
    [/spice/i, 'Try a different spice preference or dish.'],
  ];
  const suggestion = filters.find(([pattern]) => pattern.test(reason));
  if (suggestion) return `No dishes match these choices. ${suggestion[1]}`;
  return hasResults ? 'These dishes are the closest matches to your search.' : 'No matching dishes are available here. Try a different dish or restaurant.';
}
