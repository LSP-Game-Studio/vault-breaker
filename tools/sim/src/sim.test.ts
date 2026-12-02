// 验收表的冒烟测试：样本小、门槛放宽，只防"调数的时候把某一条调反了"。正式的数用 pnpm sim 跑。
import { describe, expect, it } from 'vitest';
import { campaign, experimentAuction, experimentPolicy, experimentRead } from './play';

describe('验收（小样本）', () => {
  it('A 读了比不读估得准，而且没有哪个动作单独给出答案', () => {
    for (const r of experimentRead(300)) {
      expect(r.errRead).toBeLessThan(r.errPrior * 0.9);
      for (const one of Object.values(r.single)) expect(one).toBeGreaterThan(r.errRead * 0.93);
    }
  });
  it('B 读了再出价的赚钱；跟到底的、敲一下就跟到底的都亏', () => {
    const [read, , all, knock] = experimentAuction(500);
    expect(read!.perLot).toBeGreaterThan(0);
    expect(all!.perLot).toBeLessThan(0);
    expect(knock!.perLot).toBeLessThan(0);
  });
  it('C 脚步一响就松手基本不出事；不管的多半被破门；全静音的赚得少', () => {
    const base = { depth: 'read', read: true } as const;
    const react = experimentPolicy('', 'site', 2, '', { ...base, door: 'react' }, 250);
    const hold = experimentPolicy('', 'site', 2, '', { ...base, door: 'hold' }, 250);
    const quiet = experimentPolicy('', 'site', 2, '', { ...base, door: 'quiet' }, 250);
    expect(react.bust).toBeLessThan(0.05);
    expect(hold.bust).toBeGreaterThan(0.5);
    expect(quiet.net).toBeLessThan(react.net * 0.9);
  });
  it('D 读了再定比"只拿第一层"和"一路撬到底"都赚', () => {
    for (const [kind, act] of [['commission', 1], ['site', 2]] as const) {
      const net = (depth: 'stop1' | 'bottom' | 'read'): number => experimentPolicy('', kind, act, '', { depth, door: 'react', read: depth === 'read' }, 300).net;
      const read = net('read');
      expect(read).toBeGreaterThan(net('stop1'));
      expect(read).toBeGreaterThan(net('bottom'));
    }
  });
  it('E 买齐全部升级要一百单以上', () => {
    const c = campaign(1);
    expect(c.allAt).toBeGreaterThan(100);
    expect(c.act2At).toBeGreaterThan(5);
  });
});
