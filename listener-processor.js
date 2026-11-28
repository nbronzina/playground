// what the master sounds like, in numbers: level, weight, air and where the hits fall.
// n0body listens through this; nothing is kept, a report goes out twice a second and is gone
class ListenerProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.blocksPerReport = Math.max(1, Math.round(0.5 * sampleRate / 128));
        this.blocks = 0;
        this.sumSq = 0;
        this.sumLow = 0;
        this.sumHigh = 0;
        this.peak = 0;
        this.quiet = 0;

        // one-pole filters: below ~150 Hz is weight, above ~4 kHz is air
        this.lowCoef = 1 - Math.exp(-2 * Math.PI * 150 / sampleRate);
        this.highCoef = 1 - Math.exp(-2 * Math.PI * 4000 / sampleRate);
        this.lowState = 0;
        this.highState = 0;

        // a hit is a block that jumps over the level it came from; 60 ms before the next one counts
        this.slow = 0;
        this.sinceOnset = 1000;
        this.refractory = Math.max(1, Math.round(0.06 * sampleRate / 128));

        this.report = { t: 0, rms: 0, peak: 0, low: 0, high: 0, quiet: 0, onsets: new Float64Array(32), count: 0 };
    }

    process(inputs) {
        const input = inputs[0];
        const left = input && input[0];
        if (!left) return true;
        const right = input[1] || left;
        const n = left.length;

        let sq = 0;
        let low = 0;
        let high = 0;
        let peak = this.peak;
        let lowState = this.lowState;
        let highState = this.highState;
        for (let i = 0; i < n; i++) {
            const x = 0.5 * (left[i] + right[i]);
            sq += x * x;
            const a = x < 0 ? -x : x;
            if (a > peak) peak = a;
            lowState += this.lowCoef * (x - lowState);
            highState += this.highCoef * (x - highState);
            low += lowState * lowState;
            const h = x - highState;
            high += h * h;
        }
        this.peak = peak;
        this.lowState = lowState;
        this.highState = highState;
        this.sumSq += sq;
        this.sumLow += low;
        this.sumHigh += high;

        const level = Math.sqrt(sq / n);
        if (level < 0.003) this.quiet++;
        this.sinceOnset++;
        if (level > this.slow * 1.8 + 0.01 && this.sinceOnset > this.refractory) {
            if (this.report.count < 32) this.report.onsets[this.report.count++] = currentTime;
            this.sinceOnset = 0;
        }
        this.slow += 0.05 * (level - this.slow);

        if (++this.blocks >= this.blocksPerReport) {
            const frames = this.blocks * n;
            const r = this.report;
            r.t = currentTime;
            r.rms = Math.sqrt(this.sumSq / frames);
            r.peak = this.peak;
            r.low = this.sumSq > 0 ? this.sumLow / this.sumSq : 0;
            r.high = this.sumSq > 0 ? this.sumHigh / this.sumSq : 0;
            r.quiet = this.quiet / this.blocks;
            this.port.postMessage(r);
            r.count = 0;
            this.blocks = 0;
            this.sumSq = 0;
            this.sumLow = 0;
            this.sumHigh = 0;
            this.peak = 0;
            this.quiet = 0;
        }
        return true;
    }
}

registerProcessor('listener-processor', ListenerProcessor);
