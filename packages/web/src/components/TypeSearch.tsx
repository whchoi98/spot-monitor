import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { formatGiB, formatGpu, type InstanceCatalog, type InstanceSpec } from '@spot-monitor/shared';
import { usePrefs } from '../app/prefs.js';
import { useRoute } from '../app/router.js';
import { searchTypes } from '../app/typeSearch.js';
import { useResource } from '../app/useResource.js';
import util from '../styles/util.module.css';
import { SearchIcon } from './icons.js';
import styles from './TypeSearch.module.css';

const CATALOG_PATH = '/api/catalog/instances';
const MAX_SHOWN = 8;

const isApple = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform);

function specLine(spec: InstanceSpec | undefined): string {
  if (!spec) return '';
  const size = `${spec.vcpu} vCPU, ${formatGiB(spec.memMiB)} GiB`;
  return spec.gpu ? `${size}, GPU ${formatGpu(spec.gpu)}` : size;
}

/**
 * Finds an instance type by name from any screen and opens it on the status screen (`?open=<type>`).
 * Ctrl+K or Cmd+K moves the focus here. The catalog is requested the first time the field is used.
 */
export function TypeSearch() {
  const { t } = usePrefs();
  const { path, navigate, setQuery } = useRoute();
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const [used, setUsed] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const catalog = useResource<InstanceCatalog>(used ? CATALOG_PATH : null);

  const types = useMemo(() => (catalog.data ? Object.keys(catalog.data.specs) : []), [catalog.data]);
  const found = useMemo(() => searchTypes(types, text, MAX_SHOWN), [types, text]);
  const count = found.matches.length;
  const activeIndex = Math.min(active, count - 1);
  const asking = text.trim() !== '';
  const open = focused && asking;

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  let message = '';
  if (open) {
    if (catalog.data == null) message = t(catalog.error ? 'search.failed' : 'search.loading');
    else if (found.total === 0) message = t('search.empty');
    else message = t('search.resultCount', { n: found.total });
  }

  function reset(): void {
    setText('');
    setActive(0);
  }

  function choose(type: string): void {
    reset();
    inputRef.current?.blur();
    if (path === '/') setQuery({ open: type });
    else navigate(`/?open=${encodeURIComponent(type)}`);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    // while a Korean syllable is being composed, Enter and the arrows belong to the input method
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' && count > 0) {
      event.preventDefault();
      setActive((activeIndex + 1) % count);
    } else if (event.key === 'ArrowUp' && count > 0) {
      event.preventDefault();
      setActive((activeIndex - 1 + count) % count);
    } else if (event.key === 'Enter') {
      const type = found.matches[activeIndex];
      if (open && type) {
        event.preventDefault();
        choose(type);
      }
    } else if (event.key === 'Escape') {
      reset();
      inputRef.current?.blur();
    }
  }

  const optionId = (index: number): string => `${listId}-${index}`;
  const listed = open && count > 0;

  return (
    <div className={styles.search}>
      <div className={styles.field}>
        <SearchIcon />
        <input
          ref={inputRef}
          className={styles.input}
          type="text"
          role="combobox"
          aria-label={t('search.label')}
          aria-autocomplete="list"
          aria-expanded={listed}
          aria-controls={listed ? listId : undefined}
          aria-activedescendant={listed ? optionId(activeIndex) : undefined}
          aria-keyshortcuts="Control+K Meta+K"
          placeholder={t('search.placeholder')}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setActive(0);
          }}
          onFocus={() => {
            setFocused(true);
            setUsed(true);
          }}
          onBlur={() => setFocused(false)}
          onKeyDown={onKeyDown}
        />
        <kbd className={styles.keys} aria-hidden="true">
          {isApple() ? '⌘K' : 'Ctrl K'}
        </kbd>
      </div>
      <div className={util.visuallyHidden} role="status">
        {message}
      </div>
      {open ? (
        // keeps the focus in the field while an option is clicked
        <div className={styles.panel} onMouseDown={(event) => event.preventDefault()}>
          {listed ? (
            <ul className={styles.list} id={listId} role="listbox" aria-label={t('search.results')}>
              {found.matches.map((type, index) => (
                <li
                  key={type}
                  id={optionId(index)}
                  className={styles.option}
                  role="option"
                  aria-selected={index === activeIndex}
                  onMouseMove={() => setActive(index)}
                  onClick={() => choose(type)}
                >
                  <span className={styles.type} data-part="type">
                    {type}
                  </span>
                  <span className={styles.spec}>{specLine(catalog.data?.specs[type])}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.note} aria-hidden="true">
              {message}
            </p>
          )}
          {found.total > count ? <p className={styles.note}>{t('search.truncated', { n: found.total, shown: count })}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
