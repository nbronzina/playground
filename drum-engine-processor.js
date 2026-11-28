const TWO_PI = 6.283185307179586;

class DrumEngineProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        const sr = sampleRate;

        // Shared noise buffer — 1 second
        const nLen = sr;
        this.nBuf = new Float32Array(nLen);
        for (let i = 0; i < nLen; i++) this.nBuf[i] = Math.random() * 2 - 1;
        this.nLen = nLen;

        // Hihat base frequencies and per-osc gain weights
        this.hhBaseF = new Float32Array([298, 366, 441, 528, 634, 748, 891, 1103]);
        this.hhOscG = new Float32Array([0.6, 0.3, 0.2, 0.15, 0.12, 0.1, 0.0857, 0.075]);

        // --- Voice states ---
        this.kick = {
            on: false, t: 0,
            // click osc phase, body osc phase, sub osc phase
            cp: 0, bp: 0, sp: 0,
            // sub lowpass filter state
            sf: this._mkF()
        };

        this.snare = {
            on: false, t: 0,
            // crack phase, body1 phase, body2 phase
            cp: 0, b1p: 0, b2p: 0,
            // noise read index
            ni: 0,
            // body peaking filter, noise HP, noise LP
            bf: this._mkF(), nhp: this._mkF(), nlp: this._mkF()
        };

        this.hihat = {
            on: false, t: 0,
            // 1 closed, longer when struck open
            len: 1,
            // 8 oscillator phases and randomized frequencies
            ph: new Float32Array(8),
            fr: new Float32Array(8),
            // metal HP filter, noise HP filter
            mf: this._mkF(), nf: this._mkF(),
            ni: 0
        };

        this.clap = {
            on: false, t: 0,
            // 4 burst delays (samples), 4 burst filter freqs, noise offsets for 5 sources
            del: new Float32Array(4),
            bfr: new Float32Array(4),
            nOff: new Float32Array(5),
            // 4 burst BP filters + 1 tail BP filter
            bf0: this._mkF(), bf1: this._mkF(), bf2: this._mkF(), bf3: this._mkF(),
            tf: this._mkF()
        };

        this.tom = {
            on: false, t: 0,
            // body phase, overtone phase, noise index
            bp: 0, op: 0, ni: 0,
            // body lowpass filter
            bf: this._mkF()
        };

        this.perc = {
            on: false, t: 0,
            // carrier phase, modulator phase
            cp: 0, mp: 0,
            // output bandpass filter
            cf: this._mkF()
        };

        // Cymbal base frequencies
        this.cyBaseF = new Float32Array([205, 295, 375, 505, 625, 835, 1015, 1205, 1555, 2015]);

        this.cymbal = {
            on: false, t: 0,
            // 10 oscillator phases and randomized frequencies
            ph: new Float32Array(10),
            fr: new Float32Array(10),
            // metal HP filter, noise HP filter
            mf: this._mkF(), nf: this._mkF(),
            ni: 0
        };

        this.rim = {
            on: false, t: 0,
            // click phase, body phase
            cp: 0, bp: 0,
            // click highpass, body bandpass
            chp: this._mkF(), bbp: this._mkF()
        };

        this.clapFilts = [this.clap.bf0, this.clap.bf1, this.clap.bf2, this.clap.bf3];

        this.voices = [this.kick, this.snare, this.hihat, this.clap, this.tom, this.perc, this.cymbal, this.rim];
        this.keys = ['kick', 'snare', 'hihat', 'clap', 'tom', 'perc', 'cymbal', 'rim'];
        this.voiceIndex = { kick: 0, snare: 1, hihat: 2, clap: 3, tom1: 4, tom: 4, perc: 5, cymbal: 6, rim: 7 };

        // Pending triggers as absolute sample frames, so a trigger sent ahead of time lands on its exact sample
        this.qMax = 64;
        this.qVoice = new Int8Array(this.qMax);
        this.qFrame = new Float64Array(this.qMax);
        this.qVel = new Float32Array(this.qMax);
        this.qOpen = new Uint8Array(this.qMax);
        this.qLen = 0;

        // Each voice renders into the scratch, then joins the mix at the level of its last hit and in its place:
        // kick and snare in the middle, the rest spread like a kit seen from the front. Equal power, unity at centre
        this.level = new Float32Array(8).fill(1);
        this.scratch = new Float32Array(4096);

        // Tune works like tape speed: a voice renders as if the sample rate were rate[v], so pitch, sweeps and
        // filters all move together and a higher voice is also shorter. Decay closes a gate inside the voice's own
        // length (natural[v], in its own time): 1 leaves it whole
        this.ratio = new Float32Array(8).fill(1);
        this.rate = new Float32Array(8).fill(sampleRate);
        this.decay = new Float32Array(8).fill(1);
        this.natural = new Float32Array([0.6, 0.2, 0.1, 0.25, 0.45, 0.15, 1.1, 0.1]);

        // A second voice for every pad, built the way the first analogue drum machines built theirs: a kick that
        // is one oscillator ringing down, a snare of two fixed tones and a snap of noise, hats and cymbal from six
        // square waves through band-pass filters, a clap of three quick bursts and a tail, a tom that barely bends,
        // a cowbell of two pulse waves, and claves. alt[v] picks it for the next hit; live[v] is what the hit that
        // is sounding was started as
        this.alt = new Uint8Array(8);
        this.live = new Uint8Array(8);
        this.naturalB = new Float32Array([1.2, 0.3, 0.1, 0.35, 0.55, 0.4, 1.5, 0.12]);
        // set so a hit of the second voice is about as loud as a hit of the first, measured over its first 60 ms
        this.gainB = new Float32Array([1.3, 1.35, 2.8, 0.85, 0.9, 0.85, 3.5, 0.4]);
        this.sixF = new Float32Array([205.3, 304.4, 369.6, 522.7, 540, 800]);
        this.kickB = { ph: 0, lp: this._mkF() };
        this.snareB = { p1: 0, p2: 0, ni: 0, hp: this._mkF(), lp: this._mkF() };
        this.hatB = { ph: new Float32Array(6), bp: this._mkF(), hp: this._mkF() };
        this.clapB = { ni: 0, bp: this._mkF() };
        this.tomB = { ph: 0, ni: 0, lp: this._mkF() };
        this.bellB = { p1: 0, p2: 0, bp: this._mkF() };
        this.cymbalB = { ph: new Float32Array(6), lo: this._mkF(), hi: this._mkF(), hp: this._mkF() };
        this.claveB = { ph: 0 };
        this.fs = sampleRate;
        const pan = [0, 0, 0.35, -0.15, -0.3, -0.4, 0.25, 0.2];
        this.panL = new Float32Array(8);
        this.panR = new Float32Array(8);
        for (let v = 0; v < 8; v++) {
            const angle = (pan[v] + 1) * Math.PI / 4;
            this.panL[v] = Math.cos(angle) * Math.SQRT2;
            this.panR[v] = Math.sin(angle) * Math.SQRT2;
        }

        this.port.onmessage = (e) => {
            const d = e.data;
            if (d.type === 'set') {
                const sv = this.voiceIndex[d.voice];
                if (sv === undefined) return;
                if (typeof d.tune === 'number') this.ratio[sv] = Math.pow(2, Math.max(-12, Math.min(12, d.tune)) / 12);
                if (typeof d.decay === 'number') this.decay[sv] = Math.max(0.1, Math.min(1, d.decay));
                if (typeof d.variant === 'number') this.alt[sv] = d.variant ? 1 : 0;
                return;
            }
            if (d.type !== 'trigger') return;
            const v = this.voiceIndex[d.voice];
            if (v === undefined || this.qLen >= this.qMax) return;
            this.qVoice[this.qLen] = v;
            this.qFrame[this.qLen] = typeof d.time === 'number' ? Math.round(d.time * sampleRate) : 0;
            this.qVel[this.qLen] = typeof d.velocity === 'number' ? Math.max(0, Math.min(1.5, d.velocity)) : 1;
            this.qOpen[this.qLen] = d.open ? 1 : 0;
            this.qLen++;
        };
    }

    _nextDue(v, n) {
        let q = -1;
        for (let j = 0; j < this.qLen; j++) {
            if (this.qVoice[j] !== v || this.qFrame[j] - currentFrame >= n) continue;
            if (q < 0 || this.qFrame[j] < this.qFrame[q]) q = j;
        }
        return q;
    }

    _dequeue(q) {
        this.qLen--;
        this.qVoice[q] = this.qVoice[this.qLen];
        this.qFrame[q] = this.qFrame[this.qLen];
        this.qVel[q] = this.qVel[this.qLen];
        this.qOpen[q] = this.qOpen[this.qLen];
    }

    // the same curve as mk-1.js drumLevel: soft hits stay audible; past 1 is an accent, louder in proportion
    _level(velocity) {
        return (0.15 + 0.85 * Math.pow(Math.min(velocity, 1), 1.4)) * Math.max(1, velocity);
    }

    _mix(v, outL, outR, o, n) {
        const s = this.scratch;
        const voice = this.voices[v];
        const t0 = voice.t;
        for (let i = 0; i < n; i++) s[i] = 0;
        this._render(v, s, 0, n);
        if (this.decay[v] < 1) {
            const sr = this.rate[v];
            const end = this.decay[v] * (this.live[v] ? this.naturalB[v] : this.natural[v]) * (v === 2 ? this.hihat.len : 1);
            const open = 0.6 * end;
            for (let i = 0; i < n; i++) {
                const t = (t0 + i) / sr;
                if (t > open) s[i] *= t >= end ? 0 : 1 - (t - open) / (end - open);
            }
            if ((t0 + n) / sr >= end) voice.on = false;
        }
        if (outL === outR) {
            const g = this.level[v];
            for (let i = 0; i < n; i++) outL[o + i] += s[i] * g;
            return;
        }
        const gL = this.level[v] * this.panL[v];
        const gR = this.level[v] * this.panR[v];
        for (let i = 0; i < n; i++) {
            outL[o + i] += s[i] * gL;
            outR[o + i] += s[i] * gR;
        }
    }

    _render(v, out, o, n) {
        if (this.live[v]) {
            this._renderB(v, out, o, n);
            return;
        }
        switch (v) {
            case 0: this._renderKick(out, o, n); break;
            case 1: this._renderSnare(out, o, n); break;
            case 2: this._renderHihat(out, o, n); break;
            case 3: this._renderClap(out, o, n); break;
            case 4: this._renderTom(out, o, n); break;
            case 5: this._renderPerc(out, o, n); break;
            case 6: this._renderCymbal(out, o, n); break;
            case 7: this._renderRim(out, o, n); break;
        }
    }

    // ========= Filter factory (constructor only) =========

    _mkF() {
        return { b0: 0, b1: 0, b2: 0, a1: 0, a2: 0, x1: 0, x2: 0, y1: 0, y2: 0 };
    }

    // ========= Filter coefficient computation =========

    _lpCoef(s, f, q) {
        q = q || 1;
        const w = TWO_PI * f / this.fs, sw = Math.sin(w), cw = Math.cos(w);
        const a = sw / (2 * q), a0 = 1 + a;
        s.b0 = (1 - cw) / 2 / a0;
        s.b1 = (1 - cw) / a0;
        s.b2 = s.b0;
        s.a1 = -2 * cw / a0;
        s.a2 = (1 - a) / a0;
    }

    _hpCoef(s, f, q) {
        q = q || 1;
        const w = TWO_PI * f / this.fs, sw = Math.sin(w), cw = Math.cos(w);
        const a = sw / (2 * q), a0 = 1 + a;
        s.b0 = (1 + cw) / 2 / a0;
        s.b1 = -(1 + cw) / a0;
        s.b2 = s.b0;
        s.a1 = -2 * cw / a0;
        s.a2 = (1 - a) / a0;
    }

    _bpCoef(s, f, q) {
        q = q || 1;
        const w = TWO_PI * f / this.fs, sw = Math.sin(w), cw = Math.cos(w);
        const a = sw / (2 * q), a0 = 1 + a;
        s.b0 = a / a0;
        s.b1 = 0;
        s.b2 = -a / a0;
        s.a1 = -2 * cw / a0;
        s.a2 = (1 - a) / a0;
    }

    _pkCoef(s, f, q, dB) {
        const A = Math.pow(10, dB / 40);
        const w = TWO_PI * f / this.fs, sw = Math.sin(w), cw = Math.cos(w);
        const a = sw / (2 * q), a0 = 1 + a / A;
        s.b0 = (1 + a * A) / a0;
        s.b1 = -2 * cw / a0;
        s.b2 = (1 - a * A) / a0;
        s.a1 = -2 * cw / a0;
        s.a2 = (1 - a / A) / a0;
    }

    // ========= DSP primitives (inlined in hot paths, methods for clarity) =========

    _filt(s, x) {
        const y = s.b0 * x + s.b1 * s.x1 + s.b2 * s.x2 - s.a1 * s.y1 - s.a2 * s.y2;
        s.x2 = s.x1; s.x1 = x;
        s.y2 = s.y1; s.y1 = y;
        return y;
    }

    _rstF(s) { s.x1 = s.x2 = s.y1 = s.y2 = 0; }

    // Exponential value at time t: v0 → v1 over dur seconds
    _ea(v0, v1, t, dur) {
        if (t <= 0) return v0;
        if (t >= dur) return v1;
        return v0 * Math.pow(v1 / v0, t / dur);
    }

    // Per-sample multiplier for exponential interpolation across n samples
    _em(v0, v1, n) {
        if (n <= 1 || v0 <= 0 || v1 <= 0) return 1;
        return Math.pow(v1 / v0, 1 / n);
    }

    // ========= Trigger =========

    _trig(voice, open) {
        const key = voice === 'tom1' ? 'tom' : voice;
        const v = this[key];
        if (!v) return;

        v.on = true;
        v.t = 0;
        if (key === 'hihat') v.len = open ? 6 : 1;
        const index = this.voiceIndex[key];
        this.rate[index] = sampleRate / this.ratio[index];
        this.fs = this.rate[index];
        this.live[index] = this.alt[index];
        if (this.live[index]) {
            this._trigB(index);
            return;
        }

        switch (key) {
            case 'kick':
                v.cp = v.bp = v.sp = 0;
                this._lpCoef(v.sf, 60, 1);
                this._rstF(v.sf);
                break;

            case 'snare':
                v.cp = v.b1p = v.b2p = 0;
                v.ni = (Math.random() * this.nLen) | 0;
                this._pkCoef(v.bf, 220, 3, 6);
                this._rstF(v.bf);
                this._hpCoef(v.nhp, 2500);
                this._rstF(v.nhp);
                this._lpCoef(v.nlp, 12000);
                this._rstF(v.nlp);
                break;

            case 'hihat':
                for (let i = 0; i < 8; i++) {
                    v.ph[i] = 0;
                    v.fr[i] = this.hhBaseF[i] * (1 + Math.random() * 0.025);
                }
                this._hpCoef(v.mf, 6000);
                this._rstF(v.mf);
                v.ni = (Math.random() * this.nLen) | 0;
                this._hpCoef(v.nf, 9000);
                this._rstF(v.nf);
                break;

            case 'clap': {
                const sr = this.fs;
                for (let i = 0; i < 4; i++) {
                    v.del[i] = ((i * 0.012 + Math.random() * 0.005) * sr) | 0;
                    v.bfr[i] = 1200 + Math.random() * 400;
                    v.nOff[i] = (Math.random() * this.nLen) | 0;
                }
                v.nOff[4] = (Math.random() * this.nLen) | 0;
                this._bpCoef(v.bf0, v.bfr[0], 2);  this._rstF(v.bf0);
                this._bpCoef(v.bf1, v.bfr[1], 2);  this._rstF(v.bf1);
                this._bpCoef(v.bf2, v.bfr[2], 2);  this._rstF(v.bf2);
                this._bpCoef(v.bf3, v.bfr[3], 2);  this._rstF(v.bf3);
                this._bpCoef(v.tf, 1000, 1);        this._rstF(v.tf);
                break;
            }

            case 'tom':
                v.bp = v.op = 0;
                v.ni = (Math.random() * this.nLen) | 0;
                this._lpCoef(v.bf, 600, 1);
                this._rstF(v.bf);
                break;

            case 'perc':
                v.cp = v.mp = 0;
                this._bpCoef(v.cf, 2000, 3);
                this._rstF(v.cf);
                break;

            case 'cymbal':
                for (let i = 0; i < 10; i++) {
                    v.ph[i] = 0;
                    v.fr[i] = this.cyBaseF[i] * (1 + Math.random() * 0.03);
                }
                this._hpCoef(v.mf, 4000);
                this._rstF(v.mf);
                v.ni = (Math.random() * this.nLen) | 0;
                this._hpCoef(v.nf, 9000);
                this._rstF(v.nf);
                break;

            case 'rim':
                v.cp = v.bp = 0;
                this._hpCoef(v.chp, 1500);
                this._rstF(v.chp);
                this._bpCoef(v.bbp, 350, 8);
                this._rstF(v.bbp);
                break;
        }
    }

    // ========= Voice renderers =========

    _renderKick(out, o, n) {
        const k = this.kick, sr = this.rate[0];
        const t0 = k.t / sr;
        const t1 = (k.t + n) / sr;

        // --- Click: triangle 4500→150 / 8ms, hardClip, gain 0.9→0.001 / 15ms ---
        if (t0 < 0.015) {
            const end = Math.min(n, ((0.015 * sr) | 0) - k.t);
            if (end > 0) {
                const te = (k.t + end) / sr;
                const f0 = this._ea(4500, 150, t0, 0.008);
                const f1 = this._ea(4500, 150, te, 0.008);
                const g0 = this._ea(0.9, 0.001, t0, 0.015);
                const g1 = this._ea(0.9, 0.001, te, 0.015);
                const fm = this._em(f0, f1, end);
                const gm = this._em(g0, g1, end);
                let fr = f0, gn = g0, ph = k.cp;
                for (let i = 0; i < end; i++) {
                    const p = ph - (ph | 0);
                    const tri = 1 - 4 * Math.abs(p - 0.5);
                    const cl = tri * 3;
                    out[o + i] += (cl > 0.8 ? 0.8 : cl < -0.8 ? -0.8 : cl) * gn;
                    ph += fr / sr;
                    fr *= fm;
                    gn *= gm;
                }
                k.cp = ph;
            }
        }

        // --- Body: sine 160→55/35ms→40/150ms, tanh2.5, gain 1.4→0.001 / 450ms ---
        if (t0 < 0.45) {
            const end = Math.min(n, ((0.45 * sr) | 0) - k.t);
            if (end > 0) {
                const te = (k.t + end) / sr;
                const bf0 = t0 < 0.035
                    ? this._ea(160, 55, t0, 0.035)
                    : this._ea(55, 40, t0 - 0.035, 0.115);
                const bf1 = te < 0.035
                    ? this._ea(160, 55, te, 0.035)
                    : this._ea(55, 40, te - 0.035, 0.115);
                const g0 = this._ea(1.4, 0.001, t0, 0.45);
                const g1 = this._ea(1.4, 0.001, te, 0.45);
                const fm = this._em(bf0, bf1, end);
                const gm = this._em(g0, g1, end);
                let fr = bf0, gn = g0, ph = k.bp;
                for (let i = 0; i < end; i++) {
                    const s = Math.sin(TWO_PI * ph);
                    out[o + i] += Math.tanh(s * 2.5) * gn;
                    ph += fr / sr;
                    fr *= fm;
                    gn *= gm;
                }
                k.bp = ph - ((ph | 0) > 0 ? (ph | 0) : 0);
            }
        }

        // --- Sub: sine 55→35 / 250ms, LP 60Hz, gain 1.0→0.001 / 550ms ---
        if (t0 < 0.55) {
            const end = Math.min(n, ((0.55 * sr) | 0) - k.t);
            if (end > 0) {
                const te = (k.t + end) / sr;
                const f0 = this._ea(55, 35, t0, 0.25);
                const f1 = this._ea(55, 35, te, 0.25);
                const g0 = this._ea(1.0, 0.001, t0, 0.55);
                const g1 = this._ea(1.0, 0.001, te, 0.55);
                const fm = this._em(f0, f1, end);
                const gm = this._em(g0, g1, end);
                let fr = f0, gn = g0, ph = k.sp;
                for (let i = 0; i < end; i++) {
                    out[o + i] += this._filt(k.sf, Math.sin(TWO_PI * ph)) * gn;
                    ph += fr / sr;
                    fr *= fm;
                    gn *= gm;
                }
                k.sp = ph - ((ph | 0) > 0 ? (ph | 0) : 0);
            }
        }

        k.t += n;
        if (k.t / sr >= 0.6) k.on = false;
    }

    _renderSnare(out, o, n) {
        const s = this.snare, sr = this.rate[1];
        const t0 = s.t / sr;

        // --- Crack: triangle 1200→300 / 3ms, tanh4.0, gain 0.7→0.001 / 12ms ---
        if (t0 < 0.012) {
            const end = Math.min(n, ((0.012 * sr) | 0) - s.t);
            if (end > 0) {
                const te = (s.t + end) / sr;
                const f0 = this._ea(1200, 300, t0, 0.003);
                const f1 = this._ea(1200, 300, te, 0.003);
                const g0 = this._ea(0.7, 0.001, t0, 0.012);
                const g1 = this._ea(0.7, 0.001, te, 0.012);
                const fm = this._em(f0, f1, end);
                const gm = this._em(g0, g1, end);
                let fr = f0, gn = g0, ph = s.cp;
                for (let i = 0; i < end; i++) {
                    const p = ph - (ph | 0);
                    const tri = 1 - 4 * Math.abs(p - 0.5);
                    out[o + i] += Math.tanh(tri * 4.0) * gn;
                    ph += fr / sr;
                    fr *= fm;
                    gn *= gm;
                }
                s.cp = ph;
            }
        }

        // --- Body: tri 240→150/25ms + sine 185→110/40ms → peaking(220,Q3,+6dB) → gain 0.65→0.001/120ms ---
        if (t0 < 0.12) {
            const end = Math.min(n, ((0.12 * sr) | 0) - s.t);
            if (end > 0) {
                const te = (s.t + end) / sr;
                const fa0 = this._ea(240, 150, t0, 0.025);
                const fa1 = this._ea(240, 150, te, 0.025);
                const fb0 = this._ea(185, 110, t0, 0.04);
                const fb1 = this._ea(185, 110, te, 0.04);
                const g0 = this._ea(0.65, 0.001, t0, 0.12);
                const g1 = this._ea(0.65, 0.001, te, 0.12);
                const fma = this._em(fa0, fa1, end);
                const fmb = this._em(fb0, fb1, end);
                const gm = this._em(g0, g1, end);
                let fra = fa0, frb = fb0, gn = g0;
                let p1 = s.b1p, p2 = s.b2p;
                for (let i = 0; i < end; i++) {
                    const pa = p1 - (p1 | 0);
                    const mix = (1 - 4 * Math.abs(pa - 0.5)) + Math.sin(TWO_PI * p2);
                    out[o + i] += this._filt(s.bf, mix) * gn;
                    p1 += fra / sr;
                    p2 += frb / sr;
                    fra *= fma;
                    frb *= fmb;
                    gn *= gm;
                }
                s.b1p = p1 - ((p1 | 0) > 0 ? (p1 | 0) : 0);
                s.b2p = p2 - ((p2 | 0) > 0 ? (p2 | 0) : 0);
            }
        }

        // --- Noise: HP(2500) → LP(12000→5000/80ms) → gain 1.0→0.001/150ms ---
        if (t0 < 0.15) {
            const end = Math.min(n, ((0.15 * sr) | 0) - s.t);
            if (end > 0) {
                const te = (s.t + end) / sr;
                const g0 = this._ea(1.0, 0.001, t0, 0.15);
                const g1 = this._ea(1.0, 0.001, te, 0.15);
                const gm = this._em(g0, g1, end);
                // Recompute LP coefficients per-block for the sweep
                const lpf = this._ea(12000, 5000, (t0 + te) * 0.5, 0.08);
                this._lpCoef(s.nlp, lpf);
                let gn = g0;
                const nb = this.nBuf, nl = this.nLen;
                let ni = s.ni;
                for (let i = 0; i < end; i++) {
                    const raw = nb[ni % nl];
                    ni++;
                    out[o + i] += this._filt(s.nlp, this._filt(s.nhp, raw)) * gn;
                    gn *= gm;
                }
                s.ni = ni;
            }
        }

        s.t += n;
        if (s.t / sr >= 0.2) s.on = false;
    }

    _renderHihat(out, o, n) {
        const h = this.hihat, sr = this.rate[2];
        const t0 = h.t / sr;
        const metal = 0.055 * h.len, noiseEnv = 0.045 * h.len, noiseLen = 0.06 * h.len;

        // --- Metal: 8 square oscs → HP(6000) → gain 0.18→0.001/55ms (×len open) ---
        if (t0 < metal) {
            const end = Math.min(n, ((metal * sr) | 0) - h.t);
            if (end > 0) {
                const te = (h.t + end) / sr;
                const g0 = this._ea(0.18, 0.001, t0, metal);
                const g1 = this._ea(0.18, 0.001, te, metal);
                const gm = this._em(g0, g1, end);
                let gn = g0;
                const ph = h.ph, fr = h.fr, og = this.hhOscG;
                for (let i = 0; i < end; i++) {
                    let mix = 0;
                    for (let j = 0; j < 8; j++) {
                        mix += ((ph[j] - ((ph[j] | 0) + (ph[j] < 0 ? -1 : 0))) < 0.5 ? 1 : -1) * og[j];
                        ph[j] += fr[j] / sr;
                    }
                    out[o + i] += this._filt(h.mf, mix) * gn;
                    gn *= gm;
                }
            }
        }

        // --- Noise: HP(9000) → gain 0.3→0.001/45ms, buffer 60ms (×len open) ---
        if (t0 < noiseLen) {
            const end = Math.min(n, ((noiseLen * sr) | 0) - h.t);
            if (end > 0) {
                const te = (h.t + end) / sr;
                const g0 = this._ea(0.3, 0.001, t0, noiseEnv);
                const g1 = this._ea(0.3, 0.001, Math.min(te, noiseEnv), noiseEnv);
                const gm = this._em(g0, g1, end);
                let gn = g0;
                const nb = this.nBuf, nl = this.nLen;
                let ni = h.ni;
                for (let i = 0; i < end; i++) {
                    out[o + i] += this._filt(h.nf, nb[ni % nl]) * gn;
                    ni++;
                    gn *= gm;
                }
                h.ni = ni;
            }
        }

        h.t += n;
        if (h.t / sr >= 0.1 * h.len) h.on = false;
    }

    _renderClap(out, o, n) {
        const c = this.clap, sr = this.rate[3];
        const nb = this.nBuf, nl = this.nLen;
        const bFilts = this.clapFilts;

        // --- 4 noise bursts: staggered, BP filtered, gain envelopes ---
        for (let b = 0; b < 4; b++) {
            const startSamp = c.del[b];
            const noiseDur = (0.03 * sr) | 0;
            const envDur = 0.08;
            const envEndSamp = startSamp + ((envDur * sr) | 0);

            if (c.t + n <= startSamp || c.t >= envEndSamp) continue;

            const lStart = startSamp > c.t ? startSamp - c.t : 0;
            const noiseEndSamp = startSamp + noiseDur;
            const lEnd = Math.min(n, envEndSamp - c.t, noiseEndSamp - c.t);
            if (lStart >= lEnd) continue;

            const count = lEnd - lStart;
            const burstG = b === 3 ? 0.7 : 0.4;
            const tb0 = (c.t + lStart - startSamp) / sr;
            const tb1 = (c.t + lEnd - startSamp) / sr;
            const g0 = this._ea(burstG, 0.001, tb0, envDur);
            const g1 = this._ea(burstG, 0.001, tb1, envDur);
            const gm = this._em(g0, g1, count);
            let gn = g0;
            let ni = c.nOff[b] + (c.t + lStart - startSamp);
            const bf = bFilts[b];

            for (let i = lStart; i < lEnd; i++) {
                out[o + i] += this._filt(bf, nb[ni % nl]) * gn;
                ni++;
                gn *= gm;
            }
        }

        // --- Tail: starts at 40ms, noise 150ms, BP(1000), gain 0.3→0.001 / 140ms ---
        const tailStart = (0.04 * sr) | 0;
        const tailNoiseDur = (0.15 * sr) | 0;
        const tailEnvDur = 0.14;
        const tailEnvEnd = tailStart + ((tailEnvDur * sr) | 0);

        if (c.t + n > tailStart && c.t < tailEnvEnd) {
            const lStart = tailStart > c.t ? tailStart - c.t : 0;
            const lEnd = Math.min(n, tailEnvEnd - c.t, tailStart + tailNoiseDur - c.t);
            if (lStart < lEnd) {
                const count = lEnd - lStart;
                const tt0 = (c.t + lStart - tailStart) / sr;
                const tt1 = (c.t + lEnd - tailStart) / sr;
                const g0 = this._ea(0.3, 0.001, tt0, tailEnvDur);
                const g1 = this._ea(0.3, 0.001, tt1, tailEnvDur);
                const gm = this._em(g0, g1, count);
                let gn = g0;
                let ni = c.nOff[4] + (c.t + lStart - tailStart);

                for (let i = lStart; i < lEnd; i++) {
                    out[o + i] += this._filt(c.tf, nb[ni % nl]) * gn;
                    ni++;
                    gn *= gm;
                }
            }
        }

        c.t += n;
        if (c.t / sr >= 0.25) c.on = false;
    }

    _renderTom(out, o, n) {
        const v = this.tom, sr = this.rate[4];
        const t0 = v.t / sr;

        // --- Body: sine 280→110 / 300ms, LP(600), gain 1.0→0.001 / 400ms ---
        if (t0 < 0.4) {
            const end = Math.min(n, ((0.4 * sr) | 0) - v.t);
            if (end > 0) {
                const te = (v.t + end) / sr;
                const f0 = this._ea(280, 110, t0, 0.3);
                const f1 = this._ea(280, 110, te, 0.3);
                const g0 = this._ea(1.0, 0.001, t0, 0.4);
                const g1 = this._ea(1.0, 0.001, te, 0.4);
                const fm = this._em(f0, f1, end);
                const gm = this._em(g0, g1, end);
                let fr = f0, gn = g0, ph = v.bp;
                for (let i = 0; i < end; i++) {
                    out[o + i] += this._filt(v.bf, Math.sin(TWO_PI * ph)) * gn;
                    ph += fr / sr;
                    fr *= fm;
                    gn *= gm;
                }
                v.bp = ph - ((ph | 0) > 0 ? (ph | 0) : 0);
            }
        }

        // --- Overtone: triangle 560→220 / 50ms, gain 0.3→0.001 / 100ms ---
        if (t0 < 0.1) {
            const end = Math.min(n, ((0.1 * sr) | 0) - v.t);
            if (end > 0) {
                const te = (v.t + end) / sr;
                const f0 = this._ea(560, 220, t0, 0.05);
                const f1 = this._ea(560, 220, te, 0.05);
                const g0 = this._ea(0.3, 0.001, t0, 0.1);
                const g1 = this._ea(0.3, 0.001, te, 0.1);
                const fm = this._em(f0, f1, end);
                const gm = this._em(g0, g1, end);
                let fr = f0, gn = g0, ph = v.op;
                for (let i = 0; i < end; i++) {
                    const p = ph - (ph | 0);
                    out[o + i] += (1 - 4 * Math.abs(p - 0.5)) * gn;
                    ph += fr / sr;
                    fr *= fm;
                    gn *= gm;
                }
                v.op = ph;
            }
        }

        // --- Click noise: 10ms noise, gain 0.25→0.001 / 15ms ---
        if (t0 < 0.01) {
            const end = Math.min(n, ((0.01 * sr) | 0) - v.t);
            if (end > 0) {
                const te = (v.t + end) / sr;
                const g0 = this._ea(0.25, 0.001, t0, 0.015);
                const g1 = this._ea(0.25, 0.001, te, 0.015);
                const gm = this._em(g0, g1, end);
                let gn = g0;
                const nb = this.nBuf, nl = this.nLen;
                let ni = v.ni;
                for (let i = 0; i < end; i++) {
                    out[o + i] += nb[ni % nl] * gn;
                    ni++;
                    gn *= gm;
                }
                v.ni = ni;
            }
        }

        v.t += n;
        if (v.t / sr >= 0.45) v.on = false;
    }

    _renderPerc(out, o, n) {
        const p = this.perc, sr = this.rate[5];
        const t0 = p.t / sr;

        // --- FM: mod sine(2400) × modGain(800→10/100ms) → carrier sine(1800+FM) → BP(2000,Q3) → gain 0.4→0.001/100ms ---
        if (t0 < 0.1) {
            const end = Math.min(n, ((0.1 * sr) | 0) - p.t);
            if (end > 0) {
                const te = (p.t + end) / sr;
                const m0 = this._ea(800, 10, t0, 0.1);
                const m1 = this._ea(800, 10, te, 0.1);
                const g0 = this._ea(0.4, 0.001, t0, 0.1);
                const g1 = this._ea(0.4, 0.001, te, 0.1);
                const mm = this._em(m0, m1, end);
                const gm = this._em(g0, g1, end);
                let modAmt = m0, gn = g0;
                let cp = p.cp, mp = p.mp;
                for (let i = 0; i < end; i++) {
                    const mod = Math.sin(TWO_PI * mp) * modAmt;
                    const cFreq = 1800 + mod;
                    out[o + i] += this._filt(p.cf, Math.sin(TWO_PI * cp)) * gn;
                    cp += cFreq / sr;
                    mp += 2400 / sr;
                    modAmt *= mm;
                    gn *= gm;
                }
                p.cp = cp - ((cp | 0) > 0 ? (cp | 0) : 0);
                p.mp = mp - ((mp | 0) > 0 ? (mp | 0) : 0);
            }
        }

        p.t += n;
        if (p.t / sr >= 0.15) p.on = false;
    }

    _renderCymbal(out, o, n) {
        const cy = this.cymbal, sr = this.rate[6];
        const t0 = cy.t / sr;

        // --- Metal: 10 square oscs → HP(4000) → gain 0.12→0.001 / 1.0s ---
        if (t0 < 1.0) {
            const end = Math.min(n, ((1.0 * sr) | 0) - cy.t);
            if (end > 0) {
                const te = (cy.t + end) / sr;
                const g0 = this._ea(0.12, 0.001, t0, 1.0);
                const g1 = this._ea(0.12, 0.001, te, 1.0);
                const gm = this._em(g0, g1, end);
                let gn = g0;
                const ph = cy.ph, fr = cy.fr;
                for (let i = 0; i < end; i++) {
                    let mix = 0;
                    for (let j = 0; j < 10; j++) {
                        mix += ((ph[j] - ((ph[j] | 0) + (ph[j] < 0 ? -1 : 0))) < 0.5 ? 1 : -1);
                        ph[j] += fr[j] / sr;
                    }
                    out[o + i] += this._filt(cy.mf, mix) * gn;
                    gn *= gm;
                }
            }
        }

        // --- Noise: HP(9000) → gain 0.2→0.001 / 800ms, buffer 800ms ---
        if (t0 < 0.8) {
            const end = Math.min(n, ((0.8 * sr) | 0) - cy.t);
            if (end > 0) {
                const te = (cy.t + end) / sr;
                const g0 = this._ea(0.2, 0.001, t0, 0.8);
                const g1 = this._ea(0.2, 0.001, te, 0.8);
                const gm = this._em(g0, g1, end);
                let gn = g0;
                const nb = this.nBuf, nl = this.nLen;
                let ni = cy.ni;
                for (let i = 0; i < end; i++) {
                    out[o + i] += this._filt(cy.nf, nb[ni % nl]) * gn;
                    ni++;
                    gn *= gm;
                }
                cy.ni = ni;
            }
        }

        cy.t += n;
        if (cy.t / sr >= 1.1) cy.on = false;
    }

    _renderRim(out, o, n) {
        const r = this.rim, sr = this.rate[7];
        const t0 = r.t / sr;

        // --- Click: square 1800→800 / 5ms, HP(1500), gain 0.5→0.001 / 25ms ---
        if (t0 < 0.025) {
            const end = Math.min(n, ((0.025 * sr) | 0) - r.t);
            if (end > 0) {
                const te = (r.t + end) / sr;
                const f0 = this._ea(1800, 800, t0, 0.005);
                const f1 = this._ea(1800, 800, te, 0.005);
                const g0 = this._ea(0.5, 0.001, t0, 0.025);
                const g1 = this._ea(0.5, 0.001, te, 0.025);
                const fm = this._em(f0, f1, end);
                const gm = this._em(g0, g1, end);
                let fr = f0, gn = g0, ph = r.cp;
                for (let i = 0; i < end; i++) {
                    const sq = ((ph - ((ph | 0) + (ph < 0 ? -1 : 0))) < 0.5) ? 1 : -1;
                    out[o + i] += this._filt(r.chp, sq) * gn;
                    ph += fr / sr;
                    fr *= fm;
                    gn *= gm;
                }
                r.cp = ph;
            }
        }

        // --- Body: triangle 400→200 / 10ms, BP(350, Q8), gain 0.4→0.001 / 50ms ---
        if (t0 < 0.05) {
            const end = Math.min(n, ((0.05 * sr) | 0) - r.t);
            if (end > 0) {
                const te = (r.t + end) / sr;
                const f0 = this._ea(400, 200, t0, 0.01);
                const f1 = this._ea(400, 200, te, 0.01);
                const g0 = this._ea(0.4, 0.001, t0, 0.05);
                const g1 = this._ea(0.4, 0.001, te, 0.05);
                const fm = this._em(f0, f1, end);
                const gm = this._em(g0, g1, end);
                let fr = f0, gn = g0, ph = r.bp;
                for (let i = 0; i < end; i++) {
                    const p = ph - (ph | 0);
                    out[o + i] += this._filt(r.bbp, 1 - 4 * Math.abs(p - 0.5)) * gn;
                    ph += fr / sr;
                    fr *= fm;
                    gn *= gm;
                }
                r.bp = ph;
            }
        }

        r.t += n;
        if (r.t / sr >= 0.1) r.on = false;
    }

    // ========= The second set of voices =========

    _trigB(v) {
        switch (v) {
            case 0:
                this.kickB.ph = 0;
                this._lpCoef(this.kickB.lp, 1500, 0.7);
                this._rstF(this.kickB.lp);
                break;
            case 1:
                this.snareB.p1 = this.snareB.p2 = 0;
                this.snareB.ni = (Math.random() * this.nLen) | 0;
                this._hpCoef(this.snareB.hp, 1800, 0.7);
                this._rstF(this.snareB.hp);
                this._lpCoef(this.snareB.lp, 9000, 0.7);
                this._rstF(this.snareB.lp);
                break;
            case 2:
                for (let i = 0; i < 6; i++) this.hatB.ph[i] = Math.random();
                this._bpCoef(this.hatB.bp, 7100, 2.5);
                this._rstF(this.hatB.bp);
                this._hpCoef(this.hatB.hp, 7000, 0.7);
                this._rstF(this.hatB.hp);
                break;
            case 3:
                this.clapB.ni = (Math.random() * this.nLen) | 0;
                this._bpCoef(this.clapB.bp, 1100, 2.2);
                this._rstF(this.clapB.bp);
                break;
            case 4:
                this.tomB.ph = 0;
                this.tomB.ni = (Math.random() * this.nLen) | 0;
                this._lpCoef(this.tomB.lp, 400, 0.7);
                this._rstF(this.tomB.lp);
                break;
            case 5:
                this.bellB.p1 = this.bellB.p2 = 0;
                this._bpCoef(this.bellB.bp, 2640, 1.2);
                this._rstF(this.bellB.bp);
                break;
            case 6:
                for (let i = 0; i < 6; i++) this.cymbalB.ph[i] = Math.random();
                this._bpCoef(this.cymbalB.lo, 3440, 4);
                this._rstF(this.cymbalB.lo);
                this._bpCoef(this.cymbalB.hi, 7100, 2);
                this._rstF(this.cymbalB.hi);
                this._hpCoef(this.cymbalB.hp, 6500, 0.7);
                this._rstF(this.cymbalB.hp);
                break;
            case 7:
                this.claveB.ph = 0;
                break;
        }
    }

    _renderB(v, out, o, n) {
        const voice = this.voices[v], sr = this.rate[v], dt = 1 / sr;
        const len = this.naturalB[v] * (v === 2 ? voice.len : 1);
        const g = this.gainB[v];
        const nb = this.nBuf, nl = this.nLen;
        let t = voice.t / sr;

        switch (v) {
            // one oscillator ringing down: a blip of pitch as it is struck, then it sinks a little as it fades
            case 0: {
                const k = this.kickB;
                let ph = k.ph;
                for (let i = 0; i < n; i++) {
                    const f = 50 * (1 - 0.05 * (t < 0.8 ? t / 0.8 : 1)) + 120 * Math.exp(-t / 0.007);
                    const click = t < 0.006 ? this._filt(k.lp, t < 0.001 ? 1 : 0) : 0;
                    const fade = t > len - 0.1 ? Math.max(0, (len - t) / 0.1) : 1;
                    out[o + i] += Math.tanh((Math.sin(TWO_PI * ph) * Math.exp(-t / 0.26) * 1.25 + click * 0.5) * 1.3) * fade * g;
                    ph += f * dt;
                    t += dt;
                }
                k.ph = ph - Math.floor(ph);
                break;
            }
            // two fixed tones an octave apart, and a snap of high noise over them
            case 1: {
                const s = this.snareB;
                let p1 = s.p1, p2 = s.p2, ni = s.ni;
                for (let i = 0; i < n; i++) {
                    const tones = Math.sin(TWO_PI * p1) * Math.exp(-t / 0.05) * 0.55 + Math.sin(TWO_PI * p2) * Math.exp(-t / 0.03) * 0.3;
                    const snap = this._filt(s.lp, this._filt(s.hp, nb[ni % nl])) * Math.exp(-t / 0.06) * 0.75;
                    const fade = t > len - 0.03 ? Math.max(0, (len - t) / 0.03) : 1;
                    out[o + i] += (tones + snap) * fade * g;
                    p1 += 238 * dt;
                    p2 += 476 * dt;
                    ni++;
                    t += dt;
                }
                s.p1 = p1 - Math.floor(p1);
                s.p2 = p2 - Math.floor(p2);
                s.ni = ni;
                break;
            }
            // six square waves that share no harmonics, heard only through a narrow band up high
            case 2: {
                const h = this.hatB, ph = h.ph, fr = this.sixF;
                const tau = 0.014 * voice.len;
                for (let i = 0; i < n; i++) {
                    let mix = 0;
                    for (let j = 0; j < 6; j++) {
                        mix += (ph[j] - Math.floor(ph[j])) < 0.5 ? 1 : -1;
                        ph[j] += fr[j] * dt;
                    }
                    out[o + i] += this._filt(h.hp, this._filt(h.bp, mix / 6)) * Math.exp(-t / tau) * g;
                    t += dt;
                }
                for (let j = 0; j < 6; j++) ph[j] -= Math.floor(ph[j]);
                break;
            }
            // three quick bursts of band-passed noise, then a tail
            case 3: {
                const c = this.clapB;
                let ni = c.ni;
                for (let i = 0; i < n; i++) {
                    const env = t < 0.0315 ? Math.exp(-(t % 0.0105) / 0.004) : 0.8 * Math.exp(-(t - 0.0315) / 0.07);
                    const fade = t > len - 0.03 ? Math.max(0, (len - t) / 0.03) : 1;
                    out[o + i] += this._filt(c.bp, nb[ni % nl]) * env * fade * g;
                    ni++;
                    t += dt;
                }
                c.ni = ni;
                break;
            }
            // a tom that barely bends, with a breath of low noise
            case 4: {
                const m = this.tomB;
                let ph = m.ph, ni = m.ni;
                for (let i = 0; i < n; i++) {
                    const f = 150 * (1 + 0.3 * Math.exp(-t / 0.025));
                    const fade = t > len - 0.05 ? Math.max(0, (len - t) / 0.05) : 1;
                    out[o + i] += (Math.sin(TWO_PI * ph) * Math.exp(-t / 0.12) + this._filt(m.lp, nb[ni % nl]) * Math.exp(-t / 0.06) * 0.25) * fade * g;
                    ph += f * dt;
                    ni++;
                    t += dt;
                }
                m.ph = ph - Math.floor(ph);
                m.ni = ni;
                break;
            }
            // cowbell: two pulse waves a little more than a fifth apart, a hard knock and a longer ring
            case 5: {
                const b = this.bellB;
                let p1 = b.p1, p2 = b.p2;
                for (let i = 0; i < n; i++) {
                    const pair = ((p1 - Math.floor(p1)) < 0.5 ? 1 : -1) + ((p2 - Math.floor(p2)) < 0.5 ? 1 : -1);
                    const env = 0.65 * Math.exp(-t / 0.007) + 0.35 * Math.exp(-t / 0.1);
                    const fade = t > len - 0.03 ? Math.max(0, (len - t) / 0.03) : 1;
                    out[o + i] += this._filt(b.bp, pair * 0.5) * env * fade * g;
                    p1 += 587 * dt;
                    p2 += 845 * dt;
                    t += dt;
                }
                b.p1 = p1 - Math.floor(p1);
                b.p2 = p2 - Math.floor(p2);
                break;
            }
            // the same six squares as the hat, through two bands: the lower one dies first
            case 6: {
                const c = this.cymbalB, ph = c.ph, fr = this.sixF;
                for (let i = 0; i < n; i++) {
                    let mix = 0;
                    for (let j = 0; j < 6; j++) {
                        mix += (ph[j] - Math.floor(ph[j])) < 0.5 ? 1 : -1;
                        ph[j] += fr[j] * dt;
                    }
                    mix /= 6;
                    const low = this._filt(c.lo, mix) * Math.exp(-t / 0.25) * 0.5;
                    const high = this._filt(c.hp, this._filt(c.hi, mix)) * Math.exp(-t / 0.42);
                    const fade = t > len - 0.1 ? Math.max(0, (len - t) / 0.1) : 1;
                    out[o + i] += (low + high) * fade * g;
                    t += dt;
                }
                for (let j = 0; j < 6; j++) ph[j] -= Math.floor(ph[j]);
                break;
            }
            // claves: one high tone, gone almost at once
            case 7: {
                const c = this.claveB;
                let ph = c.ph;
                for (let i = 0; i < n; i++) {
                    out[o + i] += Math.sin(TWO_PI * ph) * Math.exp(-t / 0.014) * g;
                    ph += 2500 * dt;
                    t += dt;
                }
                c.ph = ph - Math.floor(ph);
                break;
            }
        }

        voice.t += n;
        if (voice.t / sr >= len) voice.on = false;
    }

    // ========= Main process =========

    process(inputs, outputs) {
        const out = outputs[0][0];
        if (!out) return true;
        // a mono output (an older page that didn't ask for two channels) gets both sides summed into one
        const outR = outputs[0][1] || out;
        const n = out.length;

        for (let i = 0; i < n; i++) out[i] = 0;
        if (outR !== out) for (let i = 0; i < n; i++) outR[i] = 0;

        for (let v = 0; v < 8; v++) {
            const voice = this.voices[v];
            let pos = 0;
            for (let q = this._nextDue(v, n); q >= 0; q = this._nextDue(v, n)) {
                let at = this.qFrame[q] - currentFrame;
                if (at < pos) at = pos;
                if (at > pos && voice.on) this._mix(v, out, outR, pos, at - pos);
                this._trig(this.keys[v], this.qOpen[q] === 1);
                this.level[v] = this._level(this.qVel[q]);
                this._dequeue(q);
                pos = at;
            }
            if (voice.on && pos < n) this._mix(v, out, outR, pos, n - pos);
        }

        return true;
    }
}

registerProcessor('drum-engine-processor', DrumEngineProcessor);
