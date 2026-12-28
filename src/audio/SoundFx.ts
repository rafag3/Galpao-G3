// Sons sintetizados com Web Audio (nenhum arquivo para baixar, nada gravado
// de outro jogo). Cada tiro é montado em camadas: estalo (transiente agudo),
// corpo (ruído filtrado que fecha rápido), soco grave e a cauda no eco do
// galpão (reverb por convolução com resposta gerada aqui). Cada arma tem a
// sua receita.
//
// Sons de outros jogadores são posicionais: volume pela distância, lado
// esquerdo/direito pelo ângulo e abafados (passa-baixa) quando estão longe ou
// atrás de parede. Quem calcula a posição é o Game; aqui só se aplica.
//
// O AudioContext só pode começar dentro de um gesto do usuário (botão Jogar).

import { settings } from '../core/Settings';

/** Onde o som está em relação a quem ouve (1 = no ouvido, centro, limpo). */
export interface Spatial {
  gain: number;
  /** -1 esquerda … +1 direita. */
  pan: number;
  /** 0 = limpo, 1 = bem abafado (longe ou atrás de parede). */
  muffle: number;
}

const NEAR: Spatial = { gain: 1, pan: 0, muffle: 0 };

interface GunVoice {
  /** Nível do estalo agudo. */
  crack: number;
  /** Passa-baixa do corpo: começa em `bodyHz` e fecha até `bodyEndHz` em `decay` s. */
  bodyHz: number;
  bodyEndHz: number;
  decay: number;
  /** Soco grave (Hz inicial) e nível. */
  thumpHz: number;
  thump: number;
  gain: number;
  /** Quanto vai para o eco do galpão. */
  reverb: number;
  /** Clique mecânico depois do tiro (ferrolho/bomba), em s; 0 = nenhum. */
  action: number;
}

const VOICES: Record<string, GunVoice> = {
  rifle762: { crack: 0.5, bodyHz: 4200, bodyEndHz: 480, decay: 0.22, thumpHz: 120, thump: 0.8, gain: 1, reverb: 0.35, action: 0 },
  rifle556: { crack: 0.65, bodyHz: 5600, bodyEndHz: 700, decay: 0.17, thumpHz: 150, thump: 0.65, gain: 0.9, reverb: 0.3, action: 0 },
  rifleLight: { crack: 0.6, bodyHz: 5000, bodyEndHz: 620, decay: 0.19, thumpHz: 140, thump: 0.65, gain: 0.88, reverb: 0.3, action: 0 },
  smg: { crack: 0.55, bodyHz: 6200, bodyEndHz: 900, decay: 0.12, thumpHz: 180, thump: 0.5, gain: 0.72, reverb: 0.22, action: 0 },
  pistol: { crack: 0.7, bodyHz: 6500, bodyEndHz: 1100, decay: 0.1, thumpHz: 210, thump: 0.45, gain: 0.65, reverb: 0.25, action: 0 },
  heavyPistol: { crack: 0.6, bodyHz: 3600, bodyEndHz: 380, decay: 0.3, thumpHz: 90, thump: 0.95, gain: 1.05, reverb: 0.45, action: 0 },
  shotgun: { crack: 0.4, bodyHz: 2600, bodyEndHz: 240, decay: 0.38, thumpHz: 70, thump: 1.1, gain: 1.15, reverb: 0.5, action: 0.42 },
  sniper: { crack: 0.9, bodyHz: 3200, bodyEndHz: 230, decay: 0.55, thumpHz: 55, thump: 1.2, gain: 1.3, reverb: 0.7, action: 0.75 },
};

export class SoundFx {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private reverbIn!: GainNode;
  private noise!: AudioBuffer;

  /** Chamar dentro do gesto do usuário. Seguro chamar mais de uma vez. */
  unlock(): void {
    try {
      if (!this.ctx) {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = (this.ctx = new Ctor());
        // Compressor no fim: rajadas e explosão não estouram o alto-falante do celular
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.ratio.value = 4;
        comp.connect(ctx.destination);
        this.master = ctx.createGain();
        this.master.connect(comp);
        this.noise = this.makeNoise(1);
        // Eco do galpão: resposta de ~1,3 s com primeiras reflexões nas chapas
        const conv = ctx.createConvolver();
        conv.buffer = this.makeImpulse(1.3);
        this.reverbIn = ctx.createGain();
        this.reverbIn.gain.value = 0.55;
        this.reverbIn.connect(conv).connect(this.master);
      }
      this.master.gain.value = settings.volume;
      void this.ctx.resume();
    } catch {
      this.ctx = null; // sem áudio: o jogo segue mudo
    }
  }

  setVolume(v: number): void {
    if (this.ctx) this.master.gain.value = v;
  }

  private makeNoise(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  /** Resposta ao impulso de um galpão de metal: reflexões cedo + cauda que cai. */
  private makeImpulse(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const n = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < n; i++) {
        const t = i / ctx.sampleRate;
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t / seconds, 3.2) * 0.6;
      }
      // Reflexões nas paredes (diferentes em cada ouvido: dá largura)
      for (const [ms, g] of [[11 + ch * 4, 0.7], [23 + ch * 7, 0.5], [41 - ch * 5, 0.35], [67 + ch * 3, 0.25]] as const) {
        const k = Math.floor((ms / 1000) * ctx.sampleRate);
        if (k < n) d[k] += g * (ch ? -1 : 1);
      }
    }
    return buf;
  }

  /**
   * Saída posicional: ganho, lado e abafamento. Devolve o nó onde ligar a
   * fonte; ele já segue para o master e (opcional) para o eco.
   */
  private out(sp: Spatial, reverb = 0): AudioNode {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.value = sp.gain;
    let head: AudioNode = g;
    if (sp.muffle > 0.01) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 16000 * Math.pow(0.04, sp.muffle); // 16 kHz → ~650 Hz
      lp.connect(g);
      head = lp;
    }
    if (Math.abs(sp.pan) > 0.02 && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, sp.pan));
      g.connect(p).connect(this.master);
    } else g.connect(this.master);
    if (reverb > 0) {
      const send = ctx.createGain();
      // Longe, o eco pesa mais que o som direto
      send.gain.value = reverb * Math.min(1, sp.gain * 0.6 + 0.4 * Math.sqrt(sp.gain));
      g.connect(send).connect(this.reverbIn);
    }
    return head;
  }

  private envelope(peak: number, attack: number, decay: number, at: number, dest: AudioNode): GainNode {
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
    g.connect(dest);
    return g;
  }

  private tone(type: OscillatorType, freq: number, peak: number, decay: number, at: number, endFreq?: number, dest?: AudioNode) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, at);
    if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, at + decay);
    o.connect(this.envelope(peak, 0.002, decay, at, dest ?? this.master));
    o.start(at);
    o.stop(at + decay + 0.05);
  }

  /** Ruído com filtro. `sweepTo` fecha o filtro ao longo do som. */
  private burst(
    dest: AudioNode,
    at: number,
    peak: number,
    decay: number,
    filter: BiquadFilterType,
    hz: number,
    opts: { sweepTo?: number; q?: number; rate?: number; offset?: number } = {},
  ): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = opts.rate ?? 0.9 + Math.random() * 0.2;
    const f = ctx.createBiquadFilter();
    f.type = filter;
    f.frequency.setValueAtTime(hz, at);
    if (opts.q) f.Q.value = opts.q;
    if (opts.sweepTo) f.frequency.exponentialRampToValueAtTime(opts.sweepTo, at + decay);
    src.connect(f).connect(this.envelope(peak, 0.002, decay, at, dest));
    src.start(at, opts.offset ?? Math.random() * 0.5);
    src.stop(at + decay + 0.05);
  }

  /** Tiro de uma arma; sem `sp`, é o do próprio jogador. */
  shot(weapon: string, sp: Spatial = NEAR): void {
    const ctx = this.ctx;
    if (!ctx || sp.gain < 0.015) return;
    const v = VOICES[weapon] ?? VOICES.rifle762;
    const t = ctx.currentTime;
    const dest = this.out({ ...sp, gain: sp.gain * v.gain }, v.reverb);
    // Estalo: ruído agudo de poucos milissegundos (some com a distância)
    if (sp.muffle < 0.7) this.burst(dest, t, v.crack * (1 - sp.muffle), 0.012, 'highpass', 3500);
    // Corpo
    this.burst(dest, t, 0.85, v.decay, 'lowpass', v.bodyHz, { sweepTo: v.bodyEndHz });
    // Soco grave
    this.tone('sine', v.thumpHz, v.thump * 0.8, v.decay * 0.6, t, v.thumpHz * 0.35, dest);
    // Ferrolho / bomba da escopeta
    if (v.action && sp.gain > 0.3) {
      this.burst(dest, t + v.action, 0.25, 0.03, 'bandpass', 2400, { q: 4 });
      this.burst(dest, t + v.action + 0.11, 0.28, 0.035, 'bandpass', 1700, { q: 4 });
    }
  }

  /** Passo no concreto/chapa: baque surdo curto, com variação. */
  footstep(sp: Spatial = { gain: 0.25, pan: 0, muffle: 0.2 }): void {
    const ctx = this.ctx;
    if (!ctx || sp.gain < 0.02) return;
    const t = ctx.currentTime;
    const dest = this.out(sp, 0.12);
    this.burst(dest, t, 0.7, 0.07, 'bandpass', 380 + Math.random() * 220, { q: 1.3, rate: 0.6 + Math.random() * 0.2 });
    this.burst(dest, t + 0.012, 0.25, 0.04, 'highpass', 2500); // areia/sujeira sob a bota
  }

  /** Faca: zunido do golpe e, se pegou, o impacto. */
  melee(heavy: boolean, landed: boolean, sp: Spatial = NEAR): void {
    const ctx = this.ctx;
    if (!ctx || sp.gain < 0.02) return;
    const t = ctx.currentTime;
    const dest = this.out(sp, 0.08);
    this.burst(dest, t, heavy ? 0.5 : 0.35, heavy ? 0.22 : 0.14, 'bandpass', heavy ? 900 : 1400, { sweepTo: heavy ? 2600 : 3200, q: 2 });
    if (landed) {
      this.burst(dest, t + 0.06, 0.6, 0.09, 'lowpass', 900, { sweepTo: 200 });
      this.tone('sine', 160, 0.4, 0.08, t + 0.06, 70, dest);
    }
  }

  /** Granada saindo da mão (pino + zunido). */
  grenadeThrow(sp: Spatial = NEAR): void {
    if (!this.ctx || sp.gain < 0.02) return;
    const t = this.ctx.currentTime;
    const dest = this.out(sp, 0.05);
    this.burst(dest, t, 0.25, 0.03, 'bandpass', 3400, { q: 6 });
    this.burst(dest, t + 0.08, 0.3, 0.2, 'bandpass', 700, { sweepTo: 1800, q: 1.5 });
  }

  /** Granada batendo no chão ou na parede. */
  grenadeBounce(sp: Spatial): void {
    if (!this.ctx || sp.gain < 0.03) return;
    const t = this.ctx.currentTime;
    const dest = this.out(sp, 0.15);
    this.tone('triangle', 1900 + Math.random() * 500, 0.18, 0.05, t, undefined, dest);
    this.burst(dest, t, 0.25, 0.04, 'bandpass', 900, { q: 3 });
  }

  /** Detonação: explosiva (estrondo), luz (estalo seco) ou fumaça (chiado longo). */
  grenadeDetonate(type: 'he' | 'flash' | 'smoke', sp: Spatial): void {
    const ctx = this.ctx;
    if (!ctx || sp.gain < 0.01) return;
    const t = ctx.currentTime;
    const dest = this.out(sp, type === 'smoke' ? 0.1 : 0.7);
    if (type === 'he') {
      this.burst(dest, t, 1, 0.7, 'lowpass', 2600, { sweepTo: 150, rate: 0.45, offset: 0 });
      this.burst(dest, t, 0.6, 0.02, 'highpass', 3000);
      this.tone('sine', 85, 0.9, 0.55, t, 32, dest);
    } else if (type === 'flash') {
      this.burst(dest, t, 1, 0.012, 'highpass', 2500);
      this.burst(dest, t, 0.8, 0.25, 'lowpass', 6000, { sweepTo: 700 });
    } else {
      this.burst(dest, t, 0.35, 2.4, 'highpass', 2200, { sweepTo: 5000, rate: 0.5 });
    }
  }

  /** Zumbido depois de ser cegado pela granada de luz. */
  ringing(seconds: number): void {
    if (!this.ctx) return;
    this.tone('sine', 3800, 0.12, Math.max(0.5, seconds), this.ctx.currentTime + 0.05);
  }

  /** Trocar de arma: dois cliques metálicos. */
  switchWeapon(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.burst(this.master, t, 0.22, 0.025, 'bandpass', 2900, { q: 5 });
    this.burst(this.master, t + 0.09, 0.18, 0.03, 'bandpass', 1900, { q: 5 });
  }

  /** Pegar arma do chão ou comprar. */
  pickup(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.burst(this.master, t, 0.3, 0.05, 'bandpass', 1200, { q: 3 });
    this.tone('square', 900, 0.06, 0.04, t + 0.05);
  }

  /** Compra confirmada. */
  buy(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.tone('triangle', 1320, 0.12, 0.06, t);
    this.tone('triangle', 1760, 0.1, 0.08, t + 0.06);
  }

  /** Bala no colete ou capacete de quem você acertou. */
  armorHit(head: boolean): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.tone('triangle', head ? 3100 : 2200, 0.12, head ? 0.18 : 0.08, t, head ? 2600 : 1800);
  }

  /** Desarme começou: cliques do alicate (mais rápidos com o kit). */
  defuseStart(kit: boolean): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (let i = 0; i < (kit ? 4 : 3); i++) this.burst(this.master, t + i * (kit ? 0.12 : 0.2), 0.2, 0.025, 'bandpass', 3200, { q: 6 });
  }

  /** Bipe da bomba plantada. */
  beep(sp: Spatial = NEAR): void {
    if (!this.ctx) return;
    this.tone('square', 2200, 0.08 * sp.gain + 0.02, 0.06, this.ctx.currentTime, undefined, this.out({ ...sp, gain: 1 }));
  }

  /** Bomba plantada / desarmada: dois tons. */
  bombEvent(planted: boolean): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.tone('triangle', planted ? 660 : 990, 0.25, 0.15, t);
    this.tone('triangle', planted ? 990 : 660, 0.25, 0.2, t + 0.16);
  }

  explosion(gain: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const dest = this.out({ gain: Math.min(1, gain), pan: 0, muffle: 0 }, 0.8);
    this.burst(dest, t, 1, 1, 'lowpass', 1800, { sweepTo: 120, rate: 0.35, offset: 0 });
    this.tone('sine', 70, 1, 0.8, t, 30, dest);
  }

  /** Fim de rodada: subida (vitória) ou descida (derrota). */
  roundEnd(won: boolean): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const notes = won ? [523, 659, 784] : [523, 415, 330];
    notes.forEach((f, i) => this.tone('triangle', f, 0.22, 0.25, t + i * 0.14));
  }

  /** Jogador levou dano. */
  hurt(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.tone('sawtooth', 220, 0.18, 0.12, t, 90);
  }

  dryFire(): void {
    if (!this.ctx) return;
    this.tone('square', 1800, 0.15, 0.03, this.ctx.currentTime);
  }

  reload(duration: number): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const click = (at: number, hz: number, g: number) => this.burst(this.master, t + at, g, 0.04, 'bandpass', hz, { q: 4 });
    click(0.25, 1300, 0.3); // pente sai
    click(duration - 0.55, 900, 0.35); // pente entra
    click(duration - 0.15, 2100, 0.3); // ferrolho
  }

  hit(head: boolean, killed: boolean): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.tone('sine', head ? 1900 : 1400, 0.25, 0.06, t);
    if (killed) this.tone('triangle', 700, 0.3, 0.18, t + 0.05, 350);
  }
}
