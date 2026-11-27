// Pontos de partida. O resultado depende do instrumento, microfone, sala e gravação.
// Notação do EQ: [frequência, ganho dB, Q]
function eq({ hp, hpSlope = 12, ls, p1, p2, p3, hs, lp }) {
  const p = { hpOn: !!hp, hpFreq: hp || 80, hpSlope, lpOn: !!lp, lpFreq: lp || 16000, lsGain: 0, lsFreq: 120, hsGain: 0, hsFreq: 8000, p1Gain: 0, p2Gain: 0, p3Gain: 0, p1Freq: 300, p2Freq: 1200, p3Freq: 4000, p1Q: 1, p2Q: 1, p3Q: 1 };
  if (ls) [p.lsFreq, p.lsGain] = ls;
  if (hs) [p.hsFreq, p.hsGain] = hs;
  [p1, p2, p3].forEach((b, i) => { if (b) [p[`p${i + 1}Freq`], p[`p${i + 1}Gain`], p[`p${i + 1}Q`]] = b; });
  return ['peq', p];
}
const comp = (threshold, ratio, attack, release, makeup = 0, knee = 6) => ['compressor', { threshold, ratio, attack, release, makeup, knee }];
const deess = (freq, threshold = -32, range = 7) => ['deesser', { freq, threshold, range }];
const sat = (drive, mix = 1) => ['saturation', { drive, mix }];
const lim = (ceiling = -1, gain = 0) => ['limiter', { ceiling, gain, release: 80 }];
const verb = (decay, mix, predelay = 20, damping = 0.55) => ['reverb', { decay, mix, predelay, damping }];

export const PRESETS = {
  Voz: {
    'Voz masculina natural': [eq({ hp: 80, p1: [250, -2, 1.2], p3: [3500, 2, 0.9], hs: [10000, 1.5] }), comp(-20, 2.5, 12, 140, 3)],
    'Voz masculina grave': [eq({ hp: 60, ls: [110, 1.5], p1: [220, -2.5, 1.4], p2: [900, -1, 1], p3: [3200, 3, 0.9], hs: [9000, 2] }), comp(-21, 3, 15, 160, 4)],
    'Voz feminina natural': [eq({ hp: 110, p1: [320, -1.5, 1.2], p3: [4500, 1.5, 0.9], hs: [11000, 1.5] }), comp(-20, 2.5, 8, 120, 3), deess(7000, -32, 5)],
    'Voz feminina suave': [eq({ hp: 120, p1: [280, 1, 0.8], p2: [2800, -1.5, 1.4], hs: [12000, 2.5] }), comp(-24, 2, 20, 180, 3), deess(7200, -34, 6), verb(1.2, 0.08)],
    'Locutor de rádio': [eq({ hp: 70, hpSlope: 24, ls: [140, 3], p1: [350, -3.5, 1.3], p3: [3800, 3.5, 0.9], hs: [10000, 2] }), comp(-24, 4, 6, 100, 7), deess(6200, -28, 6), sat(0.15), lim(-1.5, 1)],
    'Locução comercial': [eq({ hp: 90, p1: [300, -3, 1.2], p2: [1800, 1.5, 1], p3: [4800, 3.5, 0.9], hs: [11000, 2.5] }), comp(-26, 5, 3, 80, 8), deess(6500, -28, 7), lim(-1, 2)],
    'Pregação': [eq({ hp: 100, p1: [300, -2.5, 1.2], p2: [1000, -1, 1.5], p3: [3000, 3, 0.8] }), comp(-24, 3.5, 10, 200, 6, 10), deess(6500, -30, 5), lim(-1.5)],
    'Voz encorpada': [eq({ hp: 70, ls: [180, 3], p1: [500, -2, 1.2], p3: [5000, 1, 1] }), comp(-20, 3, 20, 160, 3), sat(0.25, 0.7)],
    'Voz presente': [eq({ hp: 100, p1: [350, -2, 1.2], p2: [2500, 2, 1], p3: [5000, 2.5, 1] }), comp(-20, 3, 10, 120, 3), deess(6800, -30, 5)],
    'Redução de nasalidade': [eq({ hp: 90, p1: [800, -3.5, 2.2], p2: [1200, -3, 2.5], p3: [4000, 1.5, 0.9] })],
    'Clareza e inteligibilidade': [eq({ hp: 120, hpSlope: 24, p1: [300, -3.5, 1.2], p2: [2200, 2.5, 0.9], p3: [4200, 2, 1.2] }), comp(-22, 3, 8, 110, 4), deess(6800, -30, 6)],
    'Coral': [eq({ hp: 120, p1: [350, -2, 1], p3: [5000, 1.5, 0.7], hs: [10000, 2] }), comp(-22, 2, 30, 250, 2, 12), verb(2.4, 0.2, 30)],
  },
  Violão: {
    'Original': [],
    'Mais limpo': [eq({ hp: 90, p1: [220, -3, 1.2], p2: [500, -1.5, 1.2], hs: [9000, 1] })],
    'Encorpado': [eq({ hp: 60, ls: [140, 2.5], p1: [350, -1.5, 1.4], p3: [3500, 1, 1] }), comp(-20, 2.5, 20, 150, 2)],
    'Brilhante': [eq({ hp: 90, p1: [300, -2, 1], p3: [5500, 2.5, 0.8], hs: [10000, 3.5] })],
    'Dedilhado': [eq({ hp: 80, p1: [250, -1.5, 1.2], p3: [4000, 2, 1], hs: [11000, 2] }), comp(-24, 2.5, 25, 200, 3, 10), verb(1.4, 0.12)],
    'Redução de ressonâncias': [eq({ hp: 75, p1: [110, -4, 6], p2: [220, -3.5, 5], p3: [440, -2, 4] })],
    'Presença': [eq({ hp: 90, p1: [250, -2, 1], p2: [2500, 2, 1], p3: [5000, 2.5, 1.2] })],
    'Controle de graves': [eq({ hp: 110, hpSlope: 24, ls: [180, -3], p1: [120, -2.5, 2] }), comp(-22, 3, 15, 120, 2)],
  },
  Baixo: {
    'Grave encorpado': [eq({ hp: 35, ls: [90, 3.5], p1: [280, -2.5, 1.2] }), comp(-20, 4, 25, 160, 4)],
    'Definido': [eq({ hp: 40, p1: [250, -3, 1.2], p2: [800, 2, 1.2], p3: [2500, 1.5, 1] }), comp(-20, 3.5, 20, 130, 3)],
    'Articulado': [eq({ hp: 45, ls: [80, -1], p2: [900, 2.5, 1.2], p3: [3000, 3, 1] }), comp(-22, 4, 30, 110, 4)],
    'Presença': [eq({ hp: 40, p1: [400, -1.5, 1], p2: [1200, 3, 1], p3: [2800, 2, 1.2] }), sat(0.3, 0.6)],
    'Controle de frequências indesejadas': [eq({ hp: 38, hpSlope: 24, p1: [200, -3, 3], p2: [400, -2.5, 2.5], lp: 5000 })],
  },
  Guitarra: {
    'Limpa': [eq({ hp: 90, p1: [300, -1.5, 1], p3: [3500, 1, 1] }), comp(-20, 2.5, 20, 150, 2)],
    'Cristalina': [eq({ hp: 110, p1: [400, -3, 1], p3: [4500, 2.5, 0.9], hs: [9000, 3] }), ['chorus', { rate: 0.6, depth: 0.35, mix: 0.25 }]],
    'Encorpada': [eq({ hp: 75, ls: [180, 2], p2: [800, 1.5, 0.9], lp: 9000 }), sat(0.25, 0.8)],
    'Presença': [eq({ hp: 100, p1: [300, -2, 1], p2: [1800, 2, 1], p3: [3200, 2.5, 1.2] })],
    'Distorção controlada': [eq({ hp: 100, p2: [800, 1.5, 0.8] }), ['distortion', { drive: 0.4, tone: 4200, level: -10, mix: 1 }], eq({ hp: 90, p3: [3500, -2, 1.5], lp: 7500 }), comp(-18, 3, 15, 120, 2)],
  },
  Bateria: {
    'Bumbo profundo': [eq({ hp: 30, ls: [70, 4], p1: [350, -6, 1.2], p3: [3500, 3, 1.2] }), comp(-18, 4, 25, 90, 3)],
    'Caixa definida': [eq({ hp: 90, p1: [200, 2, 1.4], p2: [700, -3, 1.6], p3: [5000, 3.5, 1] }), comp(-18, 4, 10, 120, 3)],
    'Pratos brilhantes': [eq({ hp: 350, hpSlope: 24, p2: [1500, -1.5, 1], hs: [9000, 3.5] })],
    'Bateria natural': [eq({ hp: 35, p1: [400, -2, 1], hs: [10000, 1.5] }), comp(-18, 2, 30, 150, 1.5)],
    'Bateria encorpada': [eq({ hp: 35, ls: [90, 2.5], p1: [450, -3, 1], p3: [4000, 2, 0.9] }), comp(-22, 4, 20, 100, 5), sat(0.3, 0.5)],
  },
  'Piano e teclado': {
    'Natural': [eq({ hp: 40, p1: [300, -1, 1], hs: [10000, 1] })],
    'Brilhante': [eq({ hp: 60, p1: [350, -2, 1], p3: [4000, 2, 0.8], hs: [9000, 2.5] }), comp(-20, 2, 25, 180, 1)],
  },
  Master: {
    'Master transparente': [eq({ hp: 28 }), comp(-14, 1.6, 30, 200, 1, 12), lim(-1)],
    'Música: brilho e coesão': [eq({ hp: 30, ls: [90, 1], p1: [300, -1, 0.8], hs: [11000, 1.5] }), comp(-18, 2, 25, 180, 2, 10), lim(-1, 2)],
    'Voz e podcast': [eq({ hp: 60, p1: [250, -1, 1] }), comp(-20, 2.5, 15, 160, 3, 10), lim(-1.5, 1)],
    'Comercial forte': [eq({ hp: 35, ls: [100, 1.5], p3: [3500, 1, 0.8], hs: [10000, 1.5] }), comp(-20, 3, 10, 120, 4), lim(-1, 4)],
  },
};

/** Efeitos de voz. `shift` é processado offline (altura + formantes); `chain` em tempo real. */
export const VOICE_FX = [
  { id: 'aguda', name: 'Voz aguda', shift: { semitones: 4, formant: 2 }, chain: [] },
  { id: 'grave', name: 'Voz grave', shift: { semitones: -4, formant: -2 }, chain: [] },
  { id: 'robo', name: 'Robô', chain: [['ringmod', { freq: 55, mix: 0.85 }], ['delay', { time: 22, feedback: 0.55, tone: 7000, mix: 0.45 }], comp(-22, 4, 5, 90, 4)] },
  { id: 'monstro', name: 'Monstro', shift: { semitones: -8, formant: -5 }, chain: [sat(0.45), eq({ ls: [150, 4], lp: 7000 }), verb(1.1, 0.12)] },
  { id: 'alien', name: 'Alienígena', shift: { semitones: 3, formant: 4 }, chain: [['ringmod', { freq: 180, mix: 0.35 }], ['flanger', { rate: 0.6, depth: 0.8, feedback: 0.6, mix: 0.5 }]] },
  { id: 'pirata', name: 'Pirata', shift: { semitones: -3, formant: -1.5 }, chain: [eq({ p1: [500, 2, 1], p2: [1800, 3, 1.2], lp: 8000 }), sat(0.5, 0.8), verb(0.7, 0.14, 8)] },
  { id: 'gigante', name: 'Personagem gigante', shift: { semitones: -2, formant: -6 }, chain: [verb(2.2, 0.18)] },
  { id: 'desenho', name: 'Desenho animado', shift: { semitones: 7, formant: 5 }, chain: [eq({ hp: 180, p3: [3500, 3, 1] }), comp(-20, 3, 5, 90, 3)] },
  { id: 'radio', name: 'Rádio antigo', chain: [eq({ hp: 350, hpSlope: 24, p2: [1600, 4, 0.9], lp: 3600 }), ['distortion', { drive: 0.18, tone: 3500, level: -6, mix: 0.7 }], comp(-24, 6, 3, 80, 6)] },
  { id: 'telefone', name: 'Telefone', chain: [eq({ hp: 450, hpSlope: 24, p2: [1100, 5, 1.2], lp: 3000 }), comp(-24, 5, 3, 80, 6)] },
  { id: 'eco', name: 'Eco', chain: [['echo', { time: 300, feedback: 0.45, mix: 0.4 }]] },
  { id: 'reverb', name: 'Reverb grande', chain: [verb(3.2, 0.35, 35, 0.4)] },
  { id: 'chorus', name: 'Chorus', chain: [['chorus', { rate: 1.1, depth: 0.7, mix: 0.55 }]] },
  { id: 'distorcao', name: 'Distorção', chain: [['distortion', { drive: 0.5, tone: 4500, level: -8, mix: 0.85 }]] },
  { id: 'modulacao', name: 'Modulação', chain: [['phaser', { rate: 1.4, depth: 0.9, mix: 0.6 }]] },
];
