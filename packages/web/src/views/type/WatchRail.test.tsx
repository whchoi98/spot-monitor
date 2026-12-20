import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REGIONS, type InstanceSpec, type RegionSnapshot } from '@spot-monitor/shared';
import { resetBrowser } from '../../testing/dom.js';
import { L40S, az, catalogOf, snapshotOf, spec, typeStatus } from '../../testing/status.js';
import { alternativesOf } from './WatchRail.js';

const A = REGIONS[0]!.code;
const arm = (type: string, vcpu: number, memGiB: number): InstanceSpec => ({ ...spec(type, vcpu, memGiB), arch: ['arm64'] });
const x86 = (type: string, vcpu: number, memGiB: number, gpu: InstanceSpec['gpu'] = null): InstanceSpec => ({ ...spec(type, vcpu, memGiB, gpu), arch: ['x86_64'] });

const catalog = catalogOf([
  arm('m7g.large', 2, 8),
  arm('m6g.large', 2, 8),
  arm('m8g.large', 2, 8),
  arm('t4g.large', 2, 8),
  arm('m7g.xlarge', 4, 16), // another size
  arm('c7g.large', 2, 4), // the same vCPU, less memory
  x86('m6i.large', 2, 8), // another architecture
  arm('m7gd.large', 2, 8), // not offered in the region
  x86('g6e.xlarge', 4, 32, L40S),
  x86('g6.2xlarge', 4, 32, { ...L40S, name: 'L4' }),
  x86('r6i.xlarge', 4, 32), // as large as the GPU type, without a GPU
]);
const one = (type: string, spot: number | null) => typeStatus(type, [az(`${A}a`, spot)]);
const snapshot: RegionSnapshot = snapshotOf(A, [
  one('m7g.large', 0.03),
  one('m6g.large', 0.025),
  one('m8g.large', 0.035),
  one('t4g.large', null), // offered, without a price now
  one('m7g.xlarge', 0.06),
  one('c7g.large', 0.02),
  one('m6i.large', 0.04),
  one('g6e.xlarge', 0.6),
  one('g6.2xlarge', 0.4),
  one('r6i.xlarge', 0.1),
]);

describe('alternativesOf', () => {
  it('lists the other types of the same vCPU, memory, kind and architecture that the region offers, the cheapest first', () => {
    expect(alternativesOf(catalog.specs['m7g.large']!, catalog, snapshot)).toEqual(['m6g.large', 'm8g.large', 't4g.large']);
  });
  it('gives a GPU type only GPU types', () => {
    expect(alternativesOf(catalog.specs['g6e.xlarge']!, catalog, snapshot)).toEqual(['g6.2xlarge']);
    expect(alternativesOf(catalog.specs['r6i.xlarge']!, catalog, snapshot)).toEqual([]);
  });
  it('lists nothing before the region has answered', () => {
    expect(alternativesOf(catalog.specs['m7g.large']!, catalog, null)).toEqual([]);
  });
});

async function mount(type: string, snap: RegionSnapshot | null = snapshot, lang?: 'en') {
  vi.resetModules();
  resetBrowser(`/?open=${type}`);
  if (lang) localStorage.setItem('sm.lang', lang);
  const { WatchRail } = await import('./WatchRail.js');
  return render(<WatchRail spec={catalog.specs[type]!} catalog={catalog} snapshot={snap} period="1d" hrefOf={(other) => `/?open=${other}`} />);
}
const railTypes = () => [...document.querySelectorAll<HTMLElement>('nav[data-rail] li[data-type]')].map((li) => li.dataset['type']);
const tab = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;

afterEach(cleanup);

describe('WatchRail alternatives', () => {
  it('has a third tab that lists the alternatives with their prices and opens one from its name', async () => {
    await mount('m7g.large');
    expect([...document.querySelectorAll<HTMLInputElement>('input[name="rail"]')].map((input) => input.value)).toEqual(['watch', 'family', 'alt']);
    fireEvent.click(tab('대체 타입'));
    expect(railTypes()).toEqual(['m6g.large', 'm8g.large', 't4g.large']);
    const first = document.querySelector<HTMLElement>('li[data-type="m6g.large"]')!;
    expect(first.textContent).toContain('0.0250');
    expect(first.querySelector('a')?.getAttribute('href')).toBe('/?open=m6g.large');
    // the type on screen is not its own alternative
    expect(document.querySelector('li[data-type="m7g.large"]')).toBeNull();
  });

  it('says so when the region has no other type of the same size', async () => {
    await mount('m7g.xlarge');
    fireEvent.click(tab('대체 타입'));
    expect(railTypes()).toEqual([]);
    expect(document.querySelector('nav[data-rail]')?.textContent).toContain('이 리전에는 vCPU, 메모리, 아키텍처, 종류(일반 또는 GPU)가 모두 같은 다른 타입이 없습니다');
  });

  it('says nothing about a missing alternative before the region has answered', async () => {
    await mount('m7g.large', null);
    fireEvent.click(tab('대체 타입'));
    expect(railTypes()).toEqual([]);
    expect(document.querySelector('nav[data-rail]')?.textContent).not.toContain('다른 타입이 없습니다');
  });

  it('speaks English', async () => {
    await mount('m7g.xlarge', snapshot, 'en');
    fireEvent.click(tab('Alternatives'));
    expect(document.querySelector('nav[data-rail]')?.textContent).toContain('No other type in this region with the same vCPU, memory, architecture and kind (general or GPU)');
  });
});
