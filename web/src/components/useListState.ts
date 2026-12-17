import { useEffect, useState } from 'react';
import { useConsole } from '../context';

interface Page { current: number; pageSize: number }
interface ListState<T> { filters: T; pages: Record<string, Page> }

export function useListState<T>(type: string, initial: T, ready: boolean) {
  const { envId, user } = useConsole();
  const key = 'apisix-list:' + JSON.stringify([user.id, envId, type]);
  const [state, setState] = useState<ListState<T>>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) ?? '{}');
      return { filters: { ...initial, ...saved.filters }, pages: saved.pages ?? {} };
    } catch { return { filters: initial, pages: {} }; }
  });
  useEffect(() => {
    try { sessionStorage.setItem(key, JSON.stringify(state)); } catch { /* Storage may be disabled. */ }
  }, [state, key]);
  useEffect(() => {
    if (!ready) return;
    const positionKey = key + ':scroll';
    function remember() {
      try { sessionStorage.setItem(positionKey, String(window.scrollY)); } catch { /* Storage may be disabled. */ }
    }
    const frame = requestAnimationFrame(() => {
      try { window.scrollTo(0, Number(sessionStorage.getItem(positionKey)) || 0); } catch { /* Storage may be disabled. */ }
      window.addEventListener('scroll', remember, { passive: true });
    });
    return () => { cancelAnimationFrame(frame); window.removeEventListener('scroll', remember); };
  }, [key, ready]);
  return {
    filters: state.filters,
    setFilters(filters: T, keepPage = false) {
      setState(old => ({ filters, pages: keepPage ? old.pages : Object.fromEntries(
        Object.entries(old.pages).map(([group, page]) => [group, { ...page, current: 1 }])) }));
    },
    pagination(group = 'list') {
      return {
        current: state.pages[group]?.current ?? 1, pageSize: state.pages[group]?.pageSize ?? 20, showSizeChanger: true,
        onChange: (current: number, pageSize: number) => setState(old => ({
          ...old, pages: { ...old.pages, [group]: { current, pageSize } },
        })),
      };
    },
  };
}
