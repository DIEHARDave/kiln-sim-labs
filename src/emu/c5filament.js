// SPDX-License-Identifier: GPL-3.0-or-later
// The filament of one Creator 5 toolhead, from its spool to the nozzle: what
// the extruder motor and a hand on the toolhead's side lever do to it. The
// lever pressed halfway takes the drive gear off the filament, all the way it
// cuts it, and the blade is below the gear (the printer's owner; Flashforge's
// wiki, "Change filament on Creator 5 series"). So after a cut the strand comes
// out by hand, the piece below the blade stays, and a new strand pushes that
// out through the hot nozzle, where the two mix.
//
// Copyright (C) 2026  Hunter Laux

// Heights over the nozzle's tip, mm along the filament. The distance to the
// switch at the spool side is OpenCreator's measurement (622 mm sensor to
// nozzle); the rest is assumed: not measured on a printer
export const AT = { melt: 12, blade: 35, gear: 50, wheel: 602, switch: 622 };
/** What hangs on the printer's four holders at the start: T0 to T3 */
export const SPOOLS = [0xd2702e, 0x5d7a55, 0x8f84d6, 0xc3c5c8].map((color) => ({ color, type: 'PLA' }));
const MELT_C = 170; // below this nothing comes out, and the end sits solid in the nozzle
const HOT_PULL_C = 150; // soft enough to pull the end out of the nozzle
// The nozzle's melt mixes like a stirred pot of this much filament (mm,
// assumed): one potful pushed through leaves 37 % of the old plastic, three 5 %
const MIX_MM = 12;

const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
const rgb = (c) => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
const hex = (c) => c.reduce((n, v) => n * 256 + Math.round(v), 0);

export class C5Filament {
  /** @param {{color: number, type: string} | null} spool  loaded down to the nozzle, or none */
  constructor(spool) {
    this.spool = spool;
    /** From the nozzle up: {lo, hi, color, type}, hi Infinity: on to the spool */
    this.pieces = spool ? [{ lo: 0, hi: Infinity, ...spool }] : [];
    this.melt = rgb(spool?.color ?? 0);
    this.old = 0; // how much of the melt isn't the newest filament's, 0-1
    this.type = spool?.type ?? ''; // what the melt mostly is
    this.out = 0; // mm out of the nozzle, all told
    this.slipped = 0; // the gear turned on nothing, or on filament that couldn't go
    this.note = '';
  }

  covering(at) { return this.pieces.find((p) => p.lo < at && p.hi > at) ?? null; }
  /** The filament at the switch and at the motion wheel by the spools */
  get atSwitch() { return !!this.covering(AT.switch); }
  get atWheel() { return !!this.covering(AT.wheel); }
  /** The melt's color, coarse enough that a print's lines change it in steps */
  get color() { return hex(this.melt.map((v) => Math.min(255, Math.round(v / 6) * 6))); }

  /** The extruder motor turns by mm (forward positive), the nozzle at c °C.
   *  Returns the mm that filament moved at the wheel */
  extrude(mm, c) {
    const s = this.covering(AT.gear);
    if (!s) { this.slipped += Math.abs(mm); return 0; }
    const i = this.pieces.indexOf(s);
    const wheel = s.lo < AT.wheel && s.hi > AT.wheel;
    if (mm < 0) {
      s.lo -= mm;
      if (s.hi !== Infinity) s.hi -= mm;
      return wheel ? mm : 0;
    }
    // down onto what is below, and with it to the nozzle's tip
    let left = mm;
    for (let k = i; k >= 0 && left > 1e-9; k--) {
      const gap = this.pieces[k].lo - (k ? this.pieces[k - 1].hi : 0);
      const d = Math.min(left, Math.max(0, gap));
      if (d > 0) for (const p of this.pieces.slice(k, i + 1)) this._down(p, d);
      left -= d;
    }
    if (left > 1e-9 && c >= MELT_C) {
      this._through(left);
      for (const p of this.pieces.slice(0, i + 1)) this._down(p, left);
      for (const p of this.pieces) p.lo = Math.max(0, p.lo);
      this.pieces = this.pieces.filter((p) => p.hi > 1e-6);
      left = 0;
    }
    this.slipped += left;
    return wheel ? mm - left : 0;
  }

  _down(p, d) { p.lo -= d; if (p.hi !== Infinity) p.hi -= d; }

  // mm of what lies above the tip goes through the melt and out
  _through(mm) {
    let from = 0, left = mm;
    for (const p of this.pieces) {
      const take = Math.min(left, p.hi - from);
      if (take <= 0) continue;
      const k = 1 - Math.exp(-take / MIX_MM), to = rgb(p.color);
      this.melt = mix(this.melt, to, k);
      if (p.color === this.spool?.color && p.type === this.spool?.type) this.old *= 1 - k;
      if (k > 0.5 || this.old < 0.5) this.type = p.type;
      from += take;
      left -= take;
      if (left <= 1e-9) break;
    }
    this.out += mm;
  }

  /** What hands do: 'cut' (the lever all the way), 'pull' (halfway, the strand out at the spool side),
   *  'feed' (halfway, spool's end pushed in until it stops). false: not done, `note` says why
   *  @param {string} what  @param {number} c  @param {{color: number, type: string} | null} [spool] */
  hand(what, c, spool = null) {
    const no = (why) => { this.note = why; return false; };
    this.note = '';
    const top = this.pieces[this.pieces.length - 1];
    const strand = top && top.hi > AT.gear ? top : null; // reaches the lever's gear, or lies over it
    if (what === 'cut') {
      const p = this.covering(AT.blade);
      if (!p) return no('There is no filament at the blade.');
      this.pieces.splice(this.pieces.indexOf(p), 1, { ...p, hi: AT.blade }, { ...p, lo: AT.blade });
    } else if (what === 'pull') {
      if (!strand) return no('There is nothing to pull out.');
      if (strand.lo < AT.melt && c < HOT_PULL_C) return no('It does not come: its end is solid in the cold nozzle. Cut it first.');
      this.pieces.pop();
      if (strand.lo < AT.melt) this.pieces.push({ ...strand, lo: 0, hi: AT.melt }); // what stays in the nozzle
      this.spool = null;
    } else if (what === 'feed') {
      if (strand) return no('The old filament is still in the way. Pull it out first.');
      if (!spool) return no('');
      const lo = top ? top.hi : AT.melt;
      this.pieces.push({ lo, hi: Infinity, ...spool });
      this.spool = { ...spool };
      this.old = 1;
    } else return no('');
    return true;
  }

  /** The spool runs out: its end has just left the switch */
  runOut() {
    const top = this.covering(AT.switch);
    if (top?.hi === Infinity) top.hi = AT.switch;
    this.spool = null;
  }

  /** The nozzle unit pulled out, with what is in it below the blade */
  pullNozzle() {
    if (this.covering(AT.blade)) { this.note = 'The filament holds it. Cut the filament first.'; return false; }
    this.pieces = this.pieces.filter((p) => p.lo >= AT.blade - 1e-6);
    if (this.pieces[0]) { this.melt = rgb(this.pieces[0].color); this.type = this.pieces[0].type; }
    this.old = 0;
    return true;
  }

  /** For the page */
  state() {
    const top = this.pieces[this.pieces.length - 1];
    return {
      strand: !!top && top.hi > AT.gear, // something to pull out
      cut: !!top && top.lo >= AT.blade - 1e-6 && top.hi > AT.gear && this.pieces.length > 1 && !!this.pieces.find((p) => p.hi === AT.blade),
      spool: this.spool, melt: this.color, type: this.type, old: this.old,
    };
  }
}
