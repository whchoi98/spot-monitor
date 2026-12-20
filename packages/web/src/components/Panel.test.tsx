import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Panel } from './Panel.js';
import { Stat, StatList } from './Stat.js';

afterEach(cleanup);

describe('Panel', () => {
  it('is a region named by its one-line title', () => {
    render(<Panel title="시장 요약" data-panel="pulse">내용</Panel>);
    const region = screen.getByRole('region', { name: '시장 요약' });
    expect(region.getAttribute('data-panel')).toBe('pulse');
    expect(screen.getByRole('heading', { level: 2, name: '시장 요약' })).toBeTruthy();
    expect(region.textContent).toContain('내용');
  });
  it('shows an identifier next to the title and controls at the end of the head', () => {
    render(
      <Panel title="변동 상위" meta="ICN" actions={<button type="button">상승</button>}>
        x
      </Panel>,
    );
    const head = screen.getByRole('heading', { level: 2 }).parentElement!;
    expect(head.textContent).toContain('ICN');
    expect(head.querySelector('button')?.textContent).toBe('상승');
    // the identifier is not part of the name
    expect(screen.getByRole('region', { name: '변동 상위' })).toBeTruthy();
  });
  it('can take a lower heading level inside a screen that has its own', () => {
    render(<Panel title="AZ별 가격" level={3}>x</Panel>);
    expect(screen.getByRole('heading', { level: 3, name: 'AZ별 가격' })).toBeTruthy();
  });
});

describe('Stat', () => {
  it('pairs a label with its value in a description list', () => {
    const { container } = render(
      <StatList>
        <Stat label="On-Demand" value="0.0816" />
        <Stat label="할인" value="62%" hint="On-Demand 대비" />
      </StatList>,
    );
    expect(container.querySelector('dl')).toBeTruthy();
    expect([...container.querySelectorAll('dt')].map((el) => el.textContent)).toEqual(['On-Demand', '할인']);
    expect([...container.querySelectorAll('dd')].map((el) => el.textContent)).toEqual(['0.0816', '62%']);
    expect(container.querySelectorAll('dd')[1]?.getAttribute('title')).toBe('On-Demand 대비');
  });
});
