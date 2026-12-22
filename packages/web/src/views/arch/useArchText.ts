import { useMemo } from 'react';
import type { MessageKey, MessageParams } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { archParams } from './facts.js';

/** The texts of this screen: `t` with the numbers of FACTS filled in. */
export function useArchText(): (key: MessageKey, params?: MessageParams) => string {
  const { lang, t } = usePrefs();
  return useMemo(() => {
    const facts = archParams(lang);
    return (key, params) => t(key, params ? { ...facts, ...params } : facts);
  }, [lang, t]);
}
