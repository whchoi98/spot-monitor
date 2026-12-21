import { useState } from 'react';
import { REGIONS, type InstanceCatalog } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { routeLink, setQuery, useRoute } from '../../app/router.js';
import { reloadResource, useResource } from '../../app/useResource.js';
import { useWatchlist } from '../../app/watchlist.js';
import { Segmented } from '../../components/Segmented.js';
import find from '../find/FindView.module.css';
import { CATALOG_PATH, CATALOG_REFRESH_MS, loadState } from '../status/regionState.js';
import { CARDS_PER_PAGE, cardTypes, forecastRegion } from './cards.js';
import { ForecastCard } from './ForecastCard.js';
import styles from './ForecastView.module.css';

/** What an instance type name looks like: anything else in the address is not asked for. */
const TYPE_NAME = /^[a-z0-9-]+\.[a-z0-9-]+$/;
const TYPE_NAME_MAX = 64;

/**
 * Forecasts: one card per watched type for the Region of the address, the type the address
 * names first. The numbers come from the forecast job; nothing on this screen asks the model
 * for a forecast, and only "run explanation" asks for an explanation.
 */
export function ForecastView() {
  const { lang, t } = usePrefs();
  const { query } = useRoute();
  const watch = useWatchlist();
  const catalog = useResource<InstanceCatalog>(CATALOG_PATH, { refreshMs: CATALOG_REFRESH_MS });
  const [shown, setShown] = useState(CARDS_PER_PAGE);

  const region = forecastRegion(query);
  const named = query.get('type');
  const focus = named != null && named.length <= TYPE_NAME_MAX && TYPE_NAME.test(named) ? named : null;

  const tools = (
    <div className={styles.tools}>
      <Segmented
        legend={t('tools.region')}
        name="forecast-region"
        value={region}
        options={REGIONS.map((r) => ({ value: r.code, label: `${r.short.toUpperCase()} ${r[lang]}`, face: r.short.toUpperCase() }))}
        onChange={(code) => setQuery({ region: code })}
      />
      <p className={styles.lead}>{t('forecast.lead')}</p>
    </div>
  );

  if (!catalog.data) {
    return (
      <div className={`${find.view} ${styles.view}`} data-view="forecast">
        {tools}
        {loadState(catalog) === 'loading' ? (
          <p className={find.message} role="status">
            {t('status.loading')}
          </p>
        ) : (
          <p className={find.message} role="alert">
            {t('error.loadFailed')}{' '}
            <button type="button" className={find.link} onClick={() => reloadResource(CATALOG_PATH)}>
              {t('error.retry')}
            </button>
          </p>
        )}
      </div>
    );
  }

  const offerings = catalog.data.regions[region]?.offerings ?? {};
  const offered = (type: string): boolean => Object.hasOwn(offerings, type) && (offerings[type]?.length ?? 0) > 0;
  const { cards, missing, more } = cardTypes({ watch: watch.types, offered, focus, shown });

  return (
    <div className={`${find.view} ${styles.view}`} data-view="forecast">
      {tools}
      {watch.types.length === 0 && focus == null ? (
        <p className={find.message} data-empty="">
          {t('forecast.empty')}{' '}
          <a className={find.link} {...routeLink('/')}>
            {t('forecast.empty.link')}
          </a>
        </p>
      ) : null}
      {missing.length > 0 ? (
        <p className={styles.missing} data-missing="">
          {t('forecast.missing', { n: missing.length, types: missing.join(', ') })}
        </p>
      ) : null}
      {cards.length > 0 ? (
        <div className={styles.cards}>
          {cards.map((type) => (
            <ForecastCard key={`${region}|${type}`} type={type} region={region} />
          ))}
        </div>
      ) : null}
      {more > 0 ? (
        <button type="button" className={styles.more} data-more="" onClick={() => setShown((count) => count + CARDS_PER_PAGE)}>
          {t('forecast.more', { n: more })}
        </button>
      ) : null}
    </div>
  );
}
