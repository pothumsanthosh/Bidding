import crypto from 'node:crypto';
import { COLLECTIONS, commitChunkedBatch, type FirestoreDb, type FirestoreDocRef } from '../db/firestoreTypes.js';
import { writeMediaFile } from '../media/mediaService.js';

export interface ElectronicAuctionQuestionSpec {
  code: string; // ea40_q01 .. ea40_q40
  number: number; // 1 .. 40
  category: string;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  prompt: string;
  options: [string, string, string, string];
  correctAnswer: string;
  explanation: string;
  diagramKey?: string;
}

const SVG_DIAGRAMS: Record<string, { fileName: string; width: number; height: number; svg: string }> = {
  voltage_follower: {
    fileName: 'q01-voltage-follower.svg',
    width: 720,
    height: 400,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">
  <rect width="720" height="400" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <g stroke="#43D9C5" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <!-- Op-amp triangle -->
    <polygon points="270,115 270,295 455,205" fill="#0E1B36" stroke="#43D9C5" stroke-width="3.5"/>
    <!-- + non-inverting input (bottom-left) -->
    <line x1="120" y1="245" x2="270" y2="245" stroke="#F4F7FC"/>
    <circle cx="120" cy="245" r="5" fill="#43D9C5"/>
    <!-- - inverting input (top-left) wired directly to Vout (negative feedback) -->
    <line x1="210" y1="165" x2="270" y2="165" stroke="#F4F7FC"/>
    <line x1="210" y1="165" x2="210" y2="78" stroke="#F4F7FC"/>
    <line x1="210" y1="78" x2="520" y2="78" stroke="#43D9C5" stroke-width="3.5"/>
    <line x1="520" y1="78" x2="520" y2="205" stroke="#43D9C5" stroke-width="3.5"/>
    <!-- Output wire -->
    <line x1="455" y1="205" x2="600" y2="205" stroke="#F4F7FC"/>
    <circle cx="520" cy="205" r="5.5" fill="#F4F7FC" stroke="none"/>
    <circle cx="600" cy="205" r="5" fill="#43D9C5"/>
  </g>
  <g font-family="Inter, Arial, sans-serif" font-weight="700" fill="#F4F7FC">
    <text x="68" y="252" font-size="24" fill="#43D9C5">Vin</text>
    <text x="615" y="212" font-size="24" fill="#43D9C5">Vout</text>
    <text x="288" y="174" font-size="26" fill="#F4F7FC">−</text>
    <text x="288" y="255" font-size="26" fill="#43D9C5">+</text>
    <text x="275" y="56" font-size="18" fill="#A7B4C8">Direct Unity Feedback (Output → Inverting Input)</text>
  </g>
</svg>`,
  },
  xor_truth_table: {
    fileName: 'q03-xor-truth-table.svg',
    width: 720,
    height: 400,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">
  <rect width="720" height="400" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <rect x="70" y="48" width="580" height="304" rx="14" fill="#0D1930" stroke="#244B73" stroke-width="2"/>
  <rect x="70" y="48" width="580" height="60" rx="14" fill="#10344A"/>
  <g stroke="#244B73" stroke-width="1.5">
    <line x1="263" y1="48" x2="263" y2="352"/>
    <line x1="456" y1="48" x2="456" y2="352"/>
    <line x1="70" y1="108" x2="650" y2="108"/>
    <line x1="70" y1="169" x2="650" y2="169"/>
    <line x1="70" y1="230" x2="650" y2="230"/>
    <line x1="70" y1="291" x2="650" y2="291"/>
  </g>
  <g font-family="Inter, Arial, sans-serif" text-anchor="middle">
    <text x="166" y="88" font-size="26" font-weight="700" fill="#43D9C5">A</text>
    <text x="360" y="88" font-size="26" font-weight="700" fill="#43D9C5">B</text>
    <text x="553" y="88" font-size="26" font-weight="700" fill="#43D9C5">Output</text>
    <g font-size="28" fill="#F4F7FC" font-weight="600">
      <text x="166" y="148">0</text><text x="360" y="148">0</text><text x="553" y="148">0</text>
      <text x="166" y="209">0</text><text x="360" y="209">1</text><text x="553" y="209" fill="#43D9C5">1</text>
      <text x="166" y="270">1</text><text x="360" y="270">0</text><text x="553" y="270" fill="#43D9C5">1</text>
      <text x="166" y="331">1</text><text x="360" y="331">1</text><text x="553" y="331">0</text>
    </g>
  </g>
</svg>`,
  },
  unit_step_signal: {
    fileName: 'q09-unit-step.svg',
    width: 720,
    height: 400,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">
  <rect width="720" height="400" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <g stroke="#F4F7FC" stroke-width="2.5">
    <line x1="90" y1="320" x2="655" y2="320"/>
    <polygon points="655,314 670,320 655,326" fill="#F4F7FC" stroke="none"/>
    <line x1="90" y1="320" x2="90" y2="55"/>
    <polygon points="84,55 90,40 96,55" fill="#F4F7FC" stroke="none"/>
  </g>
  <line x1="90" y1="125" x2="345" y2="125" stroke="#64748B" stroke-width="2" stroke-dasharray="7 6"/>
  <!-- Stems: n = -4..5 -->
  <g stroke="#43D9C5" stroke-width="3.5">
    <line x1="345" y1="320" x2="345" y2="125"/>
    <line x1="402" y1="320" x2="402" y2="125"/>
    <line x1="459" y1="320" x2="459" y2="125"/>
    <line x1="516" y1="320" x2="516" y2="125"/>
    <line x1="573" y1="320" x2="573" y2="125"/>
    <line x1="630" y1="320" x2="630" y2="125"/>
  </g>
  <g fill="#43D9C5">
    <circle cx="117" cy="320" r="6"/><circle cx="174" cy="320" r="6"/><circle cx="231" cy="320" r="6"/><circle cx="288" cy="320" r="6"/>
    <circle cx="345" cy="125" r="7"/><circle cx="402" cy="125" r="7"/><circle cx="459" cy="125" r="7"/><circle cx="516" cy="125" r="7"/><circle cx="573" cy="125" r="7"/><circle cx="630" cy="125" r="7"/>
  </g>
  <g font-family="Inter, Arial, sans-serif" font-size="19" fill="#A7B4C8" text-anchor="middle">
    <text x="117" y="352">−4</text><text x="174" y="352">−3</text><text x="231" y="352">−2</text><text x="288" y="352">−1</text>
    <text x="345" y="352" fill="#43D9C5" font-weight="700">0</text>
    <text x="402" y="352">1</text><text x="459" y="352">2</text><text x="516" y="352">3</text><text x="573" y="352">4</text><text x="630" y="352">5</text>
    <text x="65" y="132" font-size="22" fill="#F4F7FC">1</text>
    <text x="65" y="326" font-size="22" fill="#F4F7FC">0</text>
    <text x="160" y="65" font-size="20" fill="#A7B4C8">Amplitude x[n]</text>
    <text x="655" y="298" font-size="22" fill="#F4F7FC">n</text>
  </g>
</svg>`,
  },
  not_gate: {
    fileName: 'q13-not-gate.svg',
    width: 720,
    height: 400,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">
  <rect width="720" height="400" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <g stroke-linecap="round" stroke-linejoin="round">
    <line x1="145" y1="200" x2="270" y2="200" stroke="#F4F7FC" stroke-width="4"/>
    <polygon points="270,115 270,285 435,200" fill="#0E1B36" stroke="#43D9C5" stroke-width="4"/>
    <circle cx="451" cy="200" r="15" fill="#0B1325" stroke="#43D9C5" stroke-width="4"/>
    <line x1="466" y1="200" x2="580" y2="200" stroke="#F4F7FC" stroke-width="4"/>
  </g>
  <g font-family="Inter, Arial, sans-serif" font-size="30" font-weight="700" fill="#F4F7FC">
    <text x="102" y="210">A</text>
    <text x="600" y="210" fill="#43D9C5">Y</text>
  </g>
</svg>`,
  },
  series_resistors: {
    fileName: 'q15-series-resistors.svg',
    width: 720,
    height: 400,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">
  <rect width="720" height="400" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <g fill="none" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="110" cy="210" r="9" stroke="#43D9C5" fill="#0B1325"/>
    <line x1="119" y1="210" x2="200" y2="210" stroke="#F4F7FC"/>
    <polyline points="200,210 212,188 232,232 252,188 272,232 292,188 304,210" stroke="#43D9C5"/>
    <line x1="304" y1="210" x2="410" y2="210" stroke="#F4F7FC"/>
    <polyline points="410,210 422,188 442,232 462,188 482,232 502,188 514,210" stroke="#43D9C5"/>
    <line x1="514" y1="210" x2="601" y2="210" stroke="#F4F7FC"/>
    <circle cx="610" cy="210" r="9" stroke="#43D9C5" fill="#0B1325"/>
  </g>
  <g font-family="Inter, Arial, sans-serif" font-size="24" font-weight="700" text-anchor="middle">
    <text x="110" y="165" fill="#F4F7FC">(+)</text>
    <text x="252" y="158" fill="#43D9C5">R1</text>
    <text x="462" y="158" fill="#43D9C5">R2</text>
    <text x="610" y="165" fill="#F4F7FC">(−)</text>
  </g>
</svg>`,
  },
  inverting_amp: {
    fileName: 'q17-inverting-amp.svg',
    width: 720,
    height: 400,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">
  <rect width="720" height="400" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <g fill="none" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round">
    <polygon points="290,120 290,290 465,205" fill="#0E1B36" stroke="#43D9C5" stroke-width="3.5"/>
    <line x1="100" y1="165" x2="155" y2="165" stroke="#F4F7FC"/>
    <polyline points="155,165 166,147 184,183 202,147 220,183 238,147 248,165" stroke="#43D9C5"/>
    <line x1="248" y1="165" x2="290" y2="165" stroke="#F4F7FC"/>
    <line x1="262" y1="165" x2="262" y2="75" stroke="#F4F7FC"/>
    <line x1="262" y1="75" x2="325" y2="75" stroke="#F4F7FC"/>
    <polyline points="325,75 336,57 354,93 372,57 390,93 408,57 418,75" stroke="#43D9C5"/>
    <line x1="418" y1="75" x2="515" y2="75" stroke="#F4F7FC"/>
    <line x1="515" y1="75" x2="515" y2="205" stroke="#F4F7FC"/>
    <line x1="465" y1="205" x2="585" y2="205" stroke="#F4F7FC"/>
    <!-- Ground on + -->
    <line x1="245" y1="245" x2="290" y2="245" stroke="#F4F7FC"/>
    <line x1="245" y1="245" x2="245" y2="305" stroke="#F4F7FC"/>
    <line x1="220" y1="305" x2="270" y2="305" stroke="#F4F7FC"/>
    <line x1="229" y1="316" x2="261" y2="316" stroke="#F4F7FC"/>
    <line x1="238" y1="327" x2="252" y2="327" stroke="#F4F7FC"/>
    <circle cx="262" cy="165" r="5" fill="#F4F7FC" stroke="none"/>
    <circle cx="515" cy="205" r="5" fill="#F4F7FC" stroke="none"/>
  </g>
  <g font-family="Inter, Arial, sans-serif" font-weight="700">
    <text x="48" y="172" font-size="24" fill="#F4F7FC">Vin</text>
    <text x="195" y="135" font-size="22" fill="#43D9C5">R1</text>
    <text x="368" y="45" font-size="22" fill="#43D9C5">Rf</text>
    <text x="600" y="213" font-size="24" fill="#F4F7FC">Vout</text>
    <text x="305" y="173" font-size="24" fill="#F4F7FC">−</text>
    <text x="305" y="253" font-size="24" fill="#43D9C5">+</text>
  </g>
</svg>`,
  },
  fm_waveforms: {
    fileName: 'q21-fm-waveform.svg',
    width: 720,
    height: 400,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">
  <rect width="720" height="400" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <text x="45" y="54" font-family="Inter, Arial, sans-serif" font-size="22" font-weight="700" fill="#43D9C5">Signal A (Identify this modulation)</text>
  <!-- Constant amplitude, frequency compressed -> sparse -> compressed -->
  <path d="M45 125 Q54 75 63 125 T81 125 T99 125 T117 125 T135 125 Q155 75 175 125 T215 125 T255 125 Q265 75 275 125 T295 125 T315 125 T335 125 T355 125 Q377 75 399 125 T443 125 T487 125 Q497 75 507 125 T527 125 T547 125 T567 125 Q590 75 615 125 T665 125" fill="none" stroke="#43D9C5" stroke-width="3.5"/>
  <text x="45" y="220" font-family="Inter, Arial, sans-serif" font-size="22" font-weight="700" fill="#9C7BFF">Signal B (Reference)</text>
  <path d="M45 270 Q150 220 270 270 T510 270 T665 270" fill="none" stroke="#9C7BFF" stroke-width="2" stroke-dasharray="6 5"/>
  <path d="M45 310 Q150 360 270 310 T510 310 T665 310" fill="none" stroke="#9C7BFF" stroke-width="2" stroke-dasharray="6 5"/>
  <path d="M45 290 L60 265 L75 315 L90 255 L105 325 L120 245 L135 335 L150 240 L165 340 L180 245 L195 335 L210 255 L225 325 L240 270 L255 310 L270 285 L285 295 L300 280 L315 305 L330 270 L345 315 L360 255 L375 330 L390 242 L405 338 L420 242 L435 338 L450 252 L465 325 L480 268 L495 312 L510 284 L525 298 L540 278 L555 312 L570 262 L585 326 L600 248 L615 334 L630 254 L645 322 L665 280" fill="none" stroke="#9C7BFF" stroke-width="2.5"/>
</svg>`,
  },
  comm_blocks: {
    fileName: 'q22-comm-blocks.svg',
    width: 720,
    height: 360,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 360">
  <rect width="720" height="360" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <text x="360" y="66" font-family="Inter, Arial, sans-serif" font-size="22" font-weight="700" fill="#43D9C5" text-anchor="middle">Unordered Functional Blocks (Arrange in Signal Flow Order)</text>
  <g font-family="Inter, Arial, sans-serif" font-size="20" font-weight="700" fill="#F4F7FC" text-anchor="middle">
    <rect x="44" y="120" width="192" height="84" rx="14" fill="#181743" stroke="#9C7BFF" stroke-width="2.5"/>
    <text x="140" y="169">Receiver</text>
    <rect x="264" y="120" width="192" height="84" rx="14" fill="#181743" stroke="#9C7BFF" stroke-width="2.5"/>
    <text x="360" y="169">Channel</text>
    <rect x="484" y="120" width="192" height="84" rx="14" fill="#181743" stroke="#9C7BFF" stroke-width="2.5"/>
    <text x="580" y="169">Transmitter</text>
    <rect x="144" y="232" width="202" height="84" rx="14" fill="#181743" stroke="#9C7BFF" stroke-width="2.5"/>
    <text x="245" y="281">Information Source</text>
    <rect x="374" y="232" width="202" height="84" rx="14" fill="#181743" stroke="#9C7BFF" stroke-width="2.5"/>
    <text x="475" y="281">Destination</text>
  </g>
</svg>`,
  },
  arduino_code: {
    fileName: 'q23-arduino-code.svg',
    width: 720,
    height: 400,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">
  <rect width="720" height="400" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <rect x="42" y="38" width="636" height="324" rx="16" fill="#0D1930" stroke="#244B73" stroke-width="2"/>
  <circle cx="72" cy="66" r="6" fill="#F06475"/><circle cx="94" cy="66" r="6" fill="#F5B942"/><circle cx="116" cy="66" r="6" fill="#28C98B"/>
  <text x="145" y="72" font-family="Inter, Arial, sans-serif" font-size="16" fill="#A7B4C8">sketch_gpio.ino</text>
  <line x1="42" y1="90" x2="678" y2="90" stroke="#1E3A5F"/>
  <g font-family="Consolas, Monaco, monospace" font-size="24" font-weight="600">
    <text x="72" y="138" fill="#9C7BFF">void <tspan fill="#43D9C5">setup</tspan><tspan fill="#F4F7FC">() {</tspan></text>
    <text x="108" y="176" fill="#43D9C5">pinMode<tspan fill="#F4F7FC">(</tspan><tspan fill="#F5B942">13</tspan><tspan fill="#F4F7FC">, </tspan><tspan fill="#F5B942">OUTPUT</tspan><tspan fill="#F4F7FC">);</tspan></text>
    <text x="72" y="212" fill="#F4F7FC">}</text>
    <text x="72" y="264" fill="#9C7BFF">void <tspan fill="#43D9C5">loop</tspan><tspan fill="#F4F7FC">() {</tspan></text>
    <text x="108" y="302" fill="#43D9C5">digitalWrite<tspan fill="#F4F7FC">(</tspan><tspan fill="#F5B942">13</tspan><tspan fill="#F4F7FC">, </tspan><tspan fill="#F5B942">HIGH</tspan><tspan fill="#F4F7FC">);</tspan></text>
    <text x="72" y="338" fill="#F4F7FC">}</text>
  </g>
</svg>`,
  },
  bridge_rectifier: {
    fileName: 'q27-bridge-rectifier.svg',
    width: 720,
    height: 400,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">
  <rect width="720" height="400" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <g fill="none" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">
    <!-- Left & Right AC inputs -->
    <circle cx="88" cy="200" r="9" stroke="#43D9C5"/>
    <line x1="97" y1="200" x2="175" y2="200" stroke="#F4F7FC"/>
    <line x1="545" y1="200" x2="623" y2="200" stroke="#F4F7FC"/>
    <circle cx="632" cy="200" r="9" stroke="#43D9C5"/>
    <!-- Bridge Diamond Wires: Left (175,200), Top (360,72), Right (545,200), Bottom (360,328) -->
    <line x1="175" y1="200" x2="360" y2="72" stroke="#F4F7FC"/>
    <line x1="545" y1="200" x2="360" y2="72" stroke="#F4F7FC"/>
    <line x1="360" y1="328" x2="175" y2="200" stroke="#F4F7FC"/>
    <line x1="360" y1="328" x2="545" y2="200" stroke="#F4F7FC"/>
    <!-- Load Resistor RL vertically across Top (+) to Bottom (-) -->
    <line x1="360" y1="72" x2="360" y2="140" stroke="#F4F7FC"/>
    <polyline points="360,140 344,152 376,170 344,188 376,206 344,224 376,242 360,254" stroke="#43D9C5"/>
    <line x1="360" y1="254" x2="360" y2="328" stroke="#F4F7FC"/>
    <!-- Diodes oriented properly toward Top (+) and away from Bottom (-) -->
    <!-- D1 (Left -> Top, conducts to +) -->
    <polygon points="256,158 282,140 269,122" transform="rotate(-35 268 140)" fill="#0E243C" stroke="#43D9C5"/>
    <line x1="274" y1="120" x2="292" y2="145" stroke="#43D9C5" stroke-width="4"/>
    <!-- D2 (Right -> Top, conducts to +) -->
    <polygon points="464,158 438,140 451,122" transform="rotate(35 452 140)" fill="#0E243C" stroke="#43D9C5"/>
    <line x1="446" y1="120" x2="428" y2="145" stroke="#43D9C5" stroke-width="4"/>
    <!-- D3 (Bottom -> Left, conducts from -) -->
    <polygon points="282,262 256,244 269,280" transform="rotate(-145 268 262)" fill="#0E243C" stroke="#43D9C5"/>
    <line x1="252" y1="272" x2="270" y2="246" stroke="#43D9C5" stroke-width="4"/>
    <!-- D4 (Bottom -> Right, conducts from -) -->
    <polygon points="438,262 464,244 451,280" transform="rotate(145 452 262)" fill="#0E243C" stroke="#43D9C5"/>
    <line x1="468" y1="272" x2="450" y2="246" stroke="#43D9C5" stroke-width="4"/>
    <circle cx="175" cy="200" r="5" fill="#F4F7FC" stroke="none"/>
    <circle cx="545" cy="200" r="5" fill="#F4F7FC" stroke="none"/>
    <circle cx="360" cy="72" r="5" fill="#43D9C5" stroke="none"/>
    <circle cx="360" cy="328" r="5" fill="#43D9C5" stroke="none"/>
  </g>
  <g font-family="Inter, Arial, sans-serif" font-size="22" font-weight="700" fill="#43D9C5">
    <text x="72" y="240" fill="#A7B4C8">AC</text>
    <text x="616" y="240" fill="#A7B4C8">AC</text>
    <text x="218" y="122">D1</text>
    <text x="480" y="122">D2</text>
    <text x="218" y="294">D3</text>
    <text x="480" y="294">D4</text>
    <text x="392" y="206">RL</text>
    <text x="380" y="72" font-size="28" fill="#28C98B">+</text>
    <text x="380" y="346" font-size="28" fill="#F06475">−</text>
  </g>
</svg>`,
  },
  parallel_resistors: {
    fileName: 'q31-parallel-resistors.svg',
    width: 720,
    height: 400,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">
  <rect width="720" height="400" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <g fill="none" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="110" cy="200" r="9" stroke="#43D9C5"/>
    <line x1="119" y1="200" x2="215" y2="200" stroke="#F4F7FC"/>
    <line x1="215" y1="125" x2="215" y2="275" stroke="#F4F7FC"/>
    <!-- Top branch R1 -->
    <line x1="215" y1="125" x2="295" y2="125" stroke="#F4F7FC"/>
    <polyline points="295,125 308,103 330,147 352,103 374,147 396,103 418,147 430,125" stroke="#43D9C5"/>
    <line x1="430" y1="125" x2="505" y2="125" stroke="#F4F7FC"/>
    <!-- Bottom branch R2 -->
    <line x1="215" y1="275" x2="295" y2="275" stroke="#F4F7FC"/>
    <polyline points="295,275 308,253 330,297 352,253 374,297 396,253 418,297 430,275" stroke="#43D9C5"/>
    <line x1="430" y1="275" x2="505" y2="275" stroke="#F4F7FC"/>
    <line x1="505" y1="125" x2="505" y2="275" stroke="#F4F7FC"/>
    <line x1="505" y1="200" x2="601" y2="200" stroke="#F4F7FC"/>
    <circle cx="610" cy="200" r="9" stroke="#43D9C5"/>
    <circle cx="215" cy="200" r="5" fill="#F4F7FC" stroke="none"/>
    <circle cx="505" cy="200" r="5" fill="#F4F7FC" stroke="none"/>
  </g>
  <g font-family="Inter, Arial, sans-serif" font-size="24" font-weight="700" text-anchor="middle">
    <text x="110" y="160" fill="#F4F7FC">(+)</text>
    <text x="362" y="88" fill="#43D9C5">R1</text>
    <text x="362" y="238" fill="#43D9C5">R2</text>
    <text x="610" y="160" fill="#F4F7FC">(−)</text>
  </g>
</svg>`,
  },
  half_adder_table: {
    fileName: 'q34-half-adder-table.svg',
    width: 720,
    height: 400,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">
  <rect width="720" height="400" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <rect x="60" y="48" width="600" height="304" rx="14" fill="#0D1930" stroke="#244B73" stroke-width="2"/>
  <rect x="60" y="48" width="600" height="60" rx="14" fill="#10344A"/>
  <g stroke="#244B73" stroke-width="1.5">
    <line x1="210" y1="48" x2="210" y2="352"/>
    <line x1="360" y1="48" x2="360" y2="352"/>
    <line x1="510" y1="48" x2="510" y2="352"/>
    <line x1="60" y1="108" x2="660" y2="108"/>
    <line x1="60" y1="169" x2="660" y2="169"/>
    <line x1="60" y1="230" x2="660" y2="230"/>
    <line x1="60" y1="291" x2="660" y2="291"/>
  </g>
  <g font-family="Inter, Arial, sans-serif" text-anchor="middle">
    <text x="135" y="88" font-size="24" font-weight="700" fill="#43D9C5">A</text>
    <text x="285" y="88" font-size="24" font-weight="700" fill="#43D9C5">B</text>
    <text x="435" y="88" font-size="24" font-weight="700" fill="#43D9C5">Sum</text>
    <text x="585" y="88" font-size="24" font-weight="700" fill="#43D9C5">Carry</text>
    <g font-size="26" fill="#F4F7FC" font-weight="600">
      <text x="135" y="148">0</text><text x="285" y="148">0</text><text x="435" y="148">0</text><text x="585" y="148">0</text>
      <text x="135" y="209">0</text><text x="285" y="209">1</text><text x="435" y="209" fill="#43D9C5">1</text><text x="585" y="209">0</text>
      <text x="135" y="270">1</text><text x="285" y="270">0</text><text x="435" y="270" fill="#43D9C5">1</text><text x="585" y="270">0</text>
      <text x="135" y="331">1</text><text x="285" y="331">1</text><text x="435" y="331">0</text><text x="585" y="331" fill="#43D9C5">1</text>
    </g>
  </g>
</svg>`,
  },
  delay_system_block: {
    fileName: 'q37-delay-system.svg',
    width: 720,
    height: 360,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 360">
  <rect width="720" height="360" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <g stroke-width="3.5" stroke-linecap="round">
    <line x1="150" y1="180" x2="265" y2="180" stroke="#F4F7FC"/>
    <polygon points="258,173 272,180 258,187" fill="#F4F7FC"/>
    <rect x="274" y="116" width="172" height="128" rx="18" fill="#102542" stroke="#43D9C5" stroke-width="3.5"/>
    <line x1="446" y1="180" x2="562" y2="180" stroke="#F4F7FC"/>
    <polygon points="555,173 569,180 555,187" fill="#F4F7FC"/>
  </g>
  <g font-family="Inter, Arial, sans-serif" text-anchor="middle" font-weight="700">
    <text x="108" y="188" font-size="28" fill="#F4F7FC">x[n]</text>
    <text x="360" y="168" font-size="22" fill="#A7B4C8">Delay</text>
    <text x="360" y="210" font-size="34" fill="#43D9C5">z⁻¹</text>
    <text x="612" y="188" font-size="28" fill="#F4F7FC">y[n]</text>
    <text x="360" y="302" font-size="22" fill="#43D9C5">y[n] = x[n − 1]</text>
  </g>
</svg>`,
  },
  rlc_underdamped: {
    fileName: 'q40-underdamped-rlc.svg',
    width: 720,
    height: 400,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400">
  <rect width="720" height="400" rx="24" fill="#0B1325" stroke="#1E3A5F" stroke-width="2"/>
  <g stroke="#F4F7FC" stroke-width="2.5">
    <line x1="90" y1="330" x2="655" y2="330"/>
    <polygon points="655,324 670,330 655,336" fill="#F4F7FC" stroke="none"/>
    <line x1="90" y1="330" x2="90" y2="55"/>
    <polygon points="84,55 90,40 96,55" fill="#F4F7FC" stroke="none"/>
  </g>
  <line x1="90" y1="168" x2="660" y2="168" stroke="#94A3B8" stroke-width="2" stroke-dasharray="8 6"/>
  <path d="M 90 330 C 120 330, 145 75, 178 75 C 210 75, 225 225, 260 225 C 294 225, 312 132, 348 132 C 384 132, 405 186, 442 186 C 478 186, 502 158, 540 158 C 578 158, 608 171, 650 168" fill="none" stroke="#43D9C5" stroke-width="4" stroke-linecap="round"/>
  <g font-family="Inter, Arial, sans-serif" font-size="20" fill="#A7B4C8">
    <text x="108" y="68">Amplitude</text>
    <text x="560" y="150" fill="#F4F7FC" font-weight="600">Final value</text>
    <text x="610" y="314">Time</text>
  </g>
</svg>`,
  },
};

export const ELECTRONIC_AUCTION_40_QUESTIONS: ElectronicAuctionQuestionSpec[] = [
  // ================= ROUND 1 – EASY (Q1–Q16) =================
  {
    code: 'ea40_q01',
    number: 1,
    category: 'Analog Electronics',
    difficulty: 'EASY',
    prompt: 'Identify the op-amp configuration shown below.',
    options: [
      'Inverting amplifier',
      'Non-inverting amplifier',
      'Voltage follower',
      'Differential amplifier',
    ],
    correctAnswer: 'Voltage follower',
    explanation:
      'The output is directly connected to the inverting input, producing unity voltage gain.',
    diagramKey: 'voltage_follower',
  },
  {
    code: 'ea40_q02',
    number: 2,
    category: 'Analog Electronics',
    difficulty: 'EASY',
    prompt: 'Which component commonly stores electrical charge?',
    options: ['Resistor', 'Inductor', 'Capacitor', 'Diode'],
    correctAnswer: 'Capacitor',
    explanation: 'A capacitor stores electrical energy in an electric field.',
  },
  {
    code: 'ea40_q03',
    number: 3,
    category: 'Digital Electronics',
    difficulty: 'EASY',
    prompt: 'Identify the logic gate using this truth table.',
    options: ['AND', 'OR', 'XOR', 'NAND'],
    correctAnswer: 'XOR',
    explanation: 'XOR produces HIGH when its two inputs are different.',
    diagramKey: 'xor_truth_table',
  },
  {
    code: 'ea40_q04',
    number: 4,
    category: 'Digital Electronics',
    difficulty: 'EASY',
    prompt:
      'Which flip-flop transfers its input to its output at the active clock edge and stores one bit?',
    options: ['SR flip-flop', 'D flip-flop', 'JK flip-flop', 'T flip-flop'],
    correctAnswer: 'D flip-flop',
    explanation: 'An edge-triggered D flip-flop samples D at the active clock edge.',
  },
  {
    code: 'ea40_q05',
    number: 5,
    category: 'Communication Systems',
    difficulty: 'EASY',
    prompt:
      'In which modulation technique does the carrier amplitude change according to the message signal?',
    options: ['AM', 'FM', 'PM', 'PCM'],
    correctAnswer: 'AM',
    explanation: 'Amplitude Modulation varies the carrier amplitude according to the message signal.',
  },
  {
    code: 'ea40_q06',
    number: 6,
    category: 'Communication Systems',
    difficulty: 'EASY',
    prompt: 'Which component is primarily used to transmit and receive electromagnetic waves?',
    options: ['Transformer', 'Antenna', 'Rectifier', 'Oscillator'],
    correctAnswer: 'Antenna',
    explanation:
      'An antenna converts electrical signals into electromagnetic waves and vice versa.',
  },
  {
    code: 'ea40_q07',
    number: 7,
    category: 'Microcontrollers and Embedded Systems',
    difficulty: 'EASY',
    prompt: 'Which popular development board is based on the ATmega328P microcontroller?',
    options: ['Raspberry Pi 4', 'Arduino Uno', 'BeagleBone Black', 'ESP32-CAM'],
    correctAnswer: 'Arduino Uno',
    explanation: 'The classic Arduino Uno uses the ATmega328P microcontroller.',
  },
  {
    code: 'ea40_q08',
    number: 8,
    category: 'Microcontrollers and Embedded Systems',
    difficulty: 'EASY',
    prompt: 'Which sensor is commonly used to measure temperature?',
    options: ['LDR', 'Ultrasonic sensor', 'LM35', 'IR receiver'],
    correctAnswer: 'LM35',
    explanation:
      'LM35 is an analog temperature sensor with a voltage output proportional to temperature.',
  },
  {
    code: 'ea40_q09',
    number: 9,
    category: 'Signals and Systems',
    difficulty: 'EASY',
    prompt: 'Identify the discrete-time signal shown.',
    options: ['Unit impulse', 'Unit step', 'Ramp', 'Sinusoidal signal'],
    correctAnswer: 'Unit step',
    explanation: 'The unit-step signal changes from zero to one at n = 0.',
    diagramKey: 'unit_step_signal',
  },
  {
    code: 'ea40_q10',
    number: 10,
    category: 'Signals and Systems',
    difficulty: 'EASY',
    prompt: 'Which of the following signals is periodic?',
    options: ['Single pulse', 'Continuous sine wave', 'Decaying exponential', 'Unit impulse'],
    correctAnswer: 'Continuous sine wave',
    explanation: 'A sine wave repeats its pattern at regular intervals.',
  },
  {
    code: 'ea40_q11',
    number: 11,
    category: 'Electronic Devices and Circuits',
    difficulty: 'EASY',
    prompt: 'In the circuit symbol of an NPN transistor, which direction does the emitter arrow point?',
    options: ['Inward', 'Outward', 'Towards the base', 'Both directions'],
    correctAnswer: 'Outward',
    explanation: 'The NPN transistor emitter arrow points outward.',
  },
  {
    code: 'ea40_q12',
    number: 12,
    category: 'Electronic Devices and Circuits',
    difficulty: 'EASY',
    prompt: 'Which component allows current to flow mainly in one direction?',
    options: ['Resistor', 'Capacitor', 'Diode', 'Inductor'],
    correctAnswer: 'Diode',
    explanation: 'A diode conducts primarily in its forward-bias direction.',
  },
  {
    code: 'ea40_q13',
    number: 13,
    category: 'VLSI Technology',
    difficulty: 'EASY',
    prompt: 'Identify the logic gate represented by the following symbol.',
    options: ['NOT gate', 'NAND gate', 'AND gate', 'XOR gate'],
    correctAnswer: 'NOT gate',
    explanation: 'A NOT gate produces the complement of its input.',
    diagramKey: 'not_gate',
  },
  {
    code: 'ea40_q14',
    number: 14,
    category: 'VLSI Technology',
    difficulty: 'EASY',
    prompt: 'Which hardware description language is commonly used to describe digital circuits?',
    options: ['HTML', 'Verilog', 'SQL', 'CSS'],
    correctAnswer: 'Verilog',
    explanation: 'Verilog is used to describe and model digital hardware.',
  },
  {
    code: 'ea40_q15',
    number: 15,
    category: 'Circuit Theory',
    difficulty: 'EASY',
    prompt: 'Identify the connection shown in the diagram.',
    options: ['Parallel connection', 'Series connection', 'Open circuit', 'Short circuit'],
    correctAnswer: 'Series connection',
    explanation: 'In a series connection, components share one current path.',
    diagramKey: 'series_resistors',
  },
  {
    code: 'ea40_q16',
    number: 16,
    category: 'Circuit Theory',
    difficulty: 'EASY',
    prompt:
      'Which law states that the total current entering a junction equals the total current leaving it?',
    options: [
      "Ohm's law",
      "Kirchhoff's Current Law",
      "Kirchhoff's Voltage Law",
      "Faraday's law",
    ],
    correctAnswer: "Kirchhoff's Current Law",
    explanation: 'KCL is based on conservation of electric charge.',
  },

  // ================= ROUND 2 – MEDIUM (Q17–Q32) =================
  {
    code: 'ea40_q17',
    number: 17,
    category: 'Analog Electronics',
    difficulty: 'MEDIUM',
    prompt:
      'An op-amp has its non-inverting terminal grounded, input connected to the inverting terminal through a resistor, and feedback connected from output to the inverting terminal. Identify the configuration.',
    options: ['Non-inverting amplifier', 'Inverting amplifier', 'Voltage follower', 'Comparator'],
    correctAnswer: 'Inverting amplifier',
    explanation: 'The output is inverted relative to the input.',
    diagramKey: 'inverting_amp',
  },
  {
    code: 'ea40_q18',
    number: 18,
    category: 'Analog Electronics',
    difficulty: 'MEDIUM',
    prompt:
      'Which op-amp circuit continuously produces a square-wave output without requiring an external input signal?',
    options: ['Integrator', 'Astable multivibrator', 'Voltage follower', 'Differential amplifier'],
    correctAnswer: 'Astable multivibrator',
    explanation: 'An astable multivibrator oscillates continuously between two output states.',
  },
  {
    code: 'ea40_q19',
    number: 19,
    category: 'Digital Electronics',
    difficulty: 'MEDIUM',
    prompt: 'Which logic gate produces a LOW output only when all its inputs are HIGH?',
    options: ['OR', 'XOR', 'NAND', 'NOR'],
    correctAnswer: 'NAND',
    explanation: 'NAND is the complement of the AND operation.',
  },
  {
    code: 'ea40_q20',
    number: 20,
    category: 'Digital Electronics',
    difficulty: 'MEDIUM',
    prompt:
      'A digital circuit changes its binary state in a fixed sequence according to clock pulses and is used for counting. Identify it.',
    options: ['Multiplexer', 'Binary counter', 'Encoder', 'Comparator'],
    correctAnswer: 'Binary counter',
    explanation: 'A binary counter advances its stored binary state in response to clock pulses.',
  },
  {
    code: 'ea40_q21',
    number: 21,
    category: 'Communication Systems',
    difficulty: 'MEDIUM',
    prompt:
      'A modulated signal maintains constant amplitude while its frequency changes according to the message signal. Identify the modulation.',
    options: ['AM', 'FM', 'PM', 'ASK'],
    correctAnswer: 'FM',
    explanation: 'Frequency Modulation varies the instantaneous carrier frequency.',
    diagramKey: 'fm_waveforms',
  },
  {
    code: 'ea40_q22',
    number: 22,
    category: 'Communication Systems',
    difficulty: 'MEDIUM',
    prompt: 'Choose the correct order of a basic communication system.',
    options: [
      'Source → Channel → Transmitter → Receiver → Destination',
      'Source → Transmitter → Channel → Receiver → Destination',
      'Transmitter → Source → Receiver → Channel → Destination',
      'Source → Receiver → Transmitter → Channel → Destination',
    ],
    correctAnswer: 'Source → Transmitter → Channel → Receiver → Destination',
    explanation:
      'The transmitter sends the source information through the channel to the receiver and destination.',
    diagramKey: 'comm_blocks',
  },
  {
    code: 'ea40_q23',
    number: 23,
    category: 'Microcontrollers and Embedded Systems',
    difficulty: 'MEDIUM',
    prompt: 'Study the Arduino code. What does it do?',
    options: [
      'Reads voltage from pin 13',
      'Sets digital pin 13 HIGH continuously',
      'Makes pin 13 an analog input',
      'Generates serial communication',
    ],
    correctAnswer: 'Sets digital pin 13 HIGH continuously',
    explanation: 'Pin 13 is configured as an output and repeatedly driven HIGH.',
    diagramKey: 'arduino_code',
  },
  {
    code: 'ea40_q24',
    number: 24,
    category: 'Microcontrollers and Embedded Systems',
    difficulty: 'MEDIUM',
    prompt: 'Which communication protocol uses SDA and SCL lines?',
    options: ['UART', 'SPI', 'I2C', 'CAN'],
    correctAnswer: 'I2C',
    explanation: 'I2C uses the Serial Data (SDA) and Serial Clock (SCL) lines.',
  },
  {
    code: 'ea40_q25',
    number: 25,
    category: 'Signals and Systems',
    difficulty: 'MEDIUM',
    prompt:
      'If a discrete-time signal x[n] is transformed into x[−n], which operation has been performed?',
    options: ['Time shifting', 'Time reversal', 'Amplitude scaling', 'Differentiation'],
    correctAnswer: 'Time reversal',
    explanation: 'Time reversal reflects the signal around the vertical axis at n = 0.',
  },
  {
    code: 'ea40_q26',
    number: 26,
    category: 'Signals and Systems',
    difficulty: 'MEDIUM',
    prompt: 'Which mathematical transform represents a signal in the frequency domain?',
    options: ['Fourier transform', 'Differentiation', 'Integration only', 'Convolution only'],
    correctAnswer: 'Fourier transform',
    explanation: 'The Fourier transform represents a signal in terms of its frequency components.',
  },
  {
    code: 'ea40_q27',
    number: 27,
    category: 'Electronic Devices and Circuits',
    difficulty: 'MEDIUM',
    prompt: 'Identify the rectifier circuit shown.',
    options: ['Half-wave rectifier', 'Full-wave bridge rectifier', 'Clipper', 'Clamper'],
    correctAnswer: 'Full-wave bridge rectifier',
    explanation:
      'A bridge rectifier uses four diodes to rectify both half-cycles of an AC input.',
    diagramKey: 'bridge_rectifier',
  },
  {
    code: 'ea40_q28',
    number: 28,
    category: 'Electronic Devices and Circuits',
    difficulty: 'MEDIUM',
    prompt: 'Which BJT terminal controls the collector current?',
    options: ['Emitter', 'Collector', 'Base', 'Substrate'],
    correctAnswer: 'Base',
    explanation: 'In normal active operation, the base current controls the collector current.',
  },
  {
    code: 'ea40_q29',
    number: 29,
    category: 'VLSI Technology',
    difficulty: 'MEDIUM',
    prompt:
      'A CMOS logic gate has PMOS transistors connected in parallel in its pull-up network and NMOS transistors connected in series in its pull-down network. Identify the gate.',
    options: ['AND', 'NAND', 'NOR', 'XOR'],
    correctAnswer: 'NAND',
    explanation: 'The parallel PMOS and series NMOS arrangement implements a CMOS NAND gate.',
  },
  {
    code: 'ea40_q30',
    number: 30,
    category: 'VLSI Technology',
    difficulty: 'MEDIUM',
    prompt: 'What is a major advantage of CMOS technology in digital integrated circuits?',
    options: [
      'Very high static power consumption',
      'Low static power consumption',
      'No power supply required',
      'Cannot be used for logic circuits',
    ],
    correctAnswer: 'Low static power consumption',
    explanation: 'CMOS circuits generally have low static power consumption when not switching.',
  },
  {
    code: 'ea40_q31',
    number: 31,
    category: 'Circuit Theory',
    difficulty: 'MEDIUM',
    prompt: 'Two resistors are connected across the same two electrical nodes. Identify the connection.',
    options: ['Series', 'Parallel', 'Open circuit', 'Short circuit'],
    correctAnswer: 'Parallel',
    explanation: 'Parallel components share the same voltage across their terminals.',
    diagramKey: 'parallel_resistors',
  },
  {
    code: 'ea40_q32',
    number: 32,
    category: 'Circuit Theory',
    difficulty: 'MEDIUM',
    prompt:
      'Which theorem states that a linear two-terminal network can be replaced by an equivalent voltage source in series with an equivalent resistance?',
    options: [
      'Norton theorem',
      'Thevenin theorem',
      'Superposition theorem',
      'Maximum power transfer theorem',
    ],
    correctAnswer: 'Thevenin theorem',
    explanation:
      "Thevenin's theorem simplifies a linear network into an equivalent voltage source and series resistance.",
  },

  // ================= ROUND 3 – HARD (Q33–Q40) =================
  {
    code: 'ea40_q33',
    number: 33,
    category: 'Analog Electronics',
    difficulty: 'HARD',
    prompt:
      'An op-amp circuit uses positive feedback and has two different switching thresholds to avoid unwanted output switching caused by noise. Identify it.',
    options: ['Schmitt trigger', 'Integrator', 'Differentiator', 'Voltage follower'],
    correctAnswer: 'Schmitt trigger',
    explanation: 'A Schmitt trigger uses hysteresis to improve noise immunity.',
  },
  {
    code: 'ea40_q34',
    number: 34,
    category: 'Digital Electronics',
    difficulty: 'HARD',
    prompt:
      'Study the half-adder truth table. Which combination of logic gates generates the Sum and Carry outputs?',
    options: ['AND and OR', 'XOR and AND', 'OR and NAND', 'NOR and XOR'],
    correctAnswer: 'XOR and AND',
    explanation: 'Sum is A XOR B, while Carry is A AND B.',
    diagramKey: 'half_adder_table',
  },
  {
    code: 'ea40_q35',
    number: 35,
    category: 'Communication Systems',
    difficulty: 'HARD',
    prompt:
      'A digital carrier uses two possible phase states to represent binary data. Which modulation technique is this?',
    options: ['ASK', 'FSK', 'BPSK', 'AM'],
    correctAnswer: 'BPSK',
    explanation: 'Binary Phase Shift Keying uses two carrier phases to represent binary symbols.',
  },
  {
    code: 'ea40_q36',
    number: 36,
    category: 'Microcontrollers and Embedded Systems',
    difficulty: 'HARD',
    prompt:
      'An external sensor generates an interrupt. The microcontroller temporarily suspends its normal execution and runs a special function to handle the event. What is this function called?',
    options: ['Main loop', 'Interrupt Service Routine', 'Compiler function', 'Reset function'],
    correctAnswer: 'Interrupt Service Routine',
    explanation: 'An ISR handles an interrupt event before normal program execution resumes.',
  },
  {
    code: 'ea40_q37',
    number: 37,
    category: 'Signals and Systems',
    difficulty: 'HARD',
    prompt: 'A discrete-time system is represented by y[n] = x[n−1]. Which statement is correct?',
    options: [
      'The system is time-invariant',
      'The system is nonlinear',
      'The system is memoryless',
      'The system is non-causal',
    ],
    correctAnswer: 'The system is time-invariant',
    explanation: 'A fixed unit delay is linear, causal, and time-invariant, but it has memory.',
    diagramKey: 'delay_system_block',
  },
  {
    code: 'ea40_q38',
    number: 38,
    category: 'Electronic Devices and Circuits',
    difficulty: 'HARD',
    prompt:
      'Which BJT amplifier configuration provides high voltage gain and approximately 180-degree phase difference between input and output?',
    options: ['Common-base', 'Common-collector', 'Common-emitter', 'Emitter follower'],
    correctAnswer: 'Common-emitter',
    explanation: 'A common-emitter amplifier provides voltage gain with phase inversion.',
  },
  {
    code: 'ea40_q39',
    number: 39,
    category: 'VLSI Technology',
    difficulty: 'HARD',
    prompt:
      'A CMOS logic gate uses PMOS transistors in series and NMOS transistors in parallel. Identify the gate.',
    options: ['NAND', 'NOR', 'AND', 'XOR'],
    correctAnswer: 'NOR',
    explanation: 'A CMOS NOR gate uses series PMOS transistors and parallel NMOS transistors.',
  },
  {
    code: 'ea40_q40',
    number: 40,
    category: 'Circuit Theory',
    difficulty: 'HARD',
    prompt:
      'The response of a second-order RLC circuit oscillates around its final value, but the oscillations gradually decrease with time. Identify the damping condition.',
    options: ['Overdamped', 'Critically damped', 'Underdamped', 'Undamped'],
    correctAnswer: 'Underdamped',
    explanation:
      'An underdamped second-order system oscillates with an exponentially decreasing amplitude.',
    diagramKey: 'rlc_underdamped',
  },
];

export const ELECTRONIC_RECOVERY_POOL: Array<[string, string, string[], string, string]> = [
  [
    'Analog Electronics',
    'What is the differential-mode voltage gain of an ideal operational amplifier?',
    ['Zero', 'Unity (1)', 'Infinite', '100'],
    'Infinite',
    'An ideal op-amp has infinite open-loop differential gain and zero input bias current.',
  ],
  [
    'Digital Electronics',
    'Which universal logic gate can implement any Boolean function on its own?',
    ['XOR gate', 'NAND gate', 'AND gate', 'Buffer gate'],
    'NAND gate',
    'Both NAND and NOR gates are functionally complete universal gates.',
  ],
  [
    'Communication Systems',
    'According to the Nyquist sampling theorem, the minimum sampling rate must be at least how many times the highest message frequency?',
    ['Half', 'Equal', 'Twice (2x)', 'Four times'],
    'Twice (2x)',
    'Sampling at fs >= 2*fm prevents spectral aliasing.',
  ],
  [
    'Microcontrollers and Embedded Systems',
    'Which AVR register configures Arduino pins as INPUT or OUTPUT internally?',
    ['PORTx register', 'PINx register', 'DDRx (Data Direction Register)', 'TCCR0'],
    'DDRx (Data Direction Register)',
    'DDRx sets pin direction on AVR microcontrollers before reading PINx or writing PORTx.',
  ],
  [
    'Signals and Systems',
    'What is the Laplace transform of a continuous-time unit impulse signal delta(t)?',
    ['1 / s', '1', 's', '0'],
    '1',
    'Integrating delta(t)*exp(-st) evaluates exp(0) = 1 across all frequencies.',
  ],
  [
    'Electronic Devices and Circuits',
    'What is the approximate forward barrier potential of a silicon p-n junction diode at room temperature?',
    ['0.2 V', '0.7 V', '1.8 V', '3.3 V'],
    '0.7 V',
    'A silicon diode typically turns on around 0.7 V (germanium ~0.3 V).',
  ],
  [
    'VLSI Technology',
    'In CMOS logic, which transistor network pulls the output HIGH to VDD?',
    ['NMOS pull-up network', 'PMOS pull-up network', 'BJT emitter follower', 'Zener array'],
    'PMOS pull-up network',
    'PMOS devices pull up cleanly to VDD while NMOS devices pull down cleanly to GND.',
  ],
  [
    'Circuit Theory',
    'Under DC steady-state conditions, how does an ideal capacitor behave?',
    ['Short circuit', 'Open circuit', 'Negative resistor', 'Constant current source'],
    'Open circuit',
    'With dV/dt = 0 at DC steady state, i = C*(dV/dt) = 0 (open circuit).',
  ],
];

export async function insertElectronicAuction40Pack(
  db: FirestoreDb,
  params: {
    eventId: string;
    ownerUserId: string;
    mediaDir?: string;
    useFixedQuestionIds?: boolean;
    includeRecoveryPool?: boolean;
  },
): Promise<{ insertedCount: number }> {
  const {
    eventId,
    ownerUserId,
    mediaDir,
    useFixedQuestionIds = false,
    includeRecoveryPool = true,
  } = params;

  const baseTime = Date.now() - 60_000;
  let insertedCount = 0;

  const existingQuestionsSnap = await db
    .collection(COLLECTIONS.questions)
    .where('eventId', '==', eventId)
    .get();
  const existingQuestionIds = new Set(existingQuestionsSnap.docs.map((d) => d.id));
  const existingRecoveryCount = existingQuestionsSnap.docs.filter((d) =>
    Boolean(d.data()?.isRecoveryPool),
  ).length;

  const ops: Array<{ kind: 'set'; ref: FirestoreDocRef; data: Record<string, unknown> }> = [];

  for (let i = 0; i < ELECTRONIC_AUCTION_40_QUESTIONS.length; i += 1) {
    const q = ELECTRONIC_AUCTION_40_QUESTIONS[i]!;
    const qId = useFixedQuestionIds ? q.code : `q_${crypto.randomUUID()}`;
    if (useFixedQuestionIds && existingQuestionIds.has(qId)) {
      continue;
    }

    const createdAt = new Date(baseTime + i * 10).toISOString();
    const images: Array<{
      id: string;
      url: string;
      mimeType: string;
      width: number;
      height: number;
      originalName: string;
      focalX: number;
      focalY: number;
    }> = [];

    if (q.diagramKey && SVG_DIAGRAMS[q.diagramKey]) {
      const diag = SVG_DIAGRAMS[q.diagramKey]!;
      const mediaId = `med_${crypto.randomUUID()}`;
      const storageKey = `${mediaId}.svg`;
      const svgBuf = Buffer.from(diag.svg, 'utf8');
      if (mediaDir) {
        writeMediaFile(mediaDir, storageKey, svgBuf);
      }
      ops.push({
        kind: 'set',
        ref: db.collection(COLLECTIONS.mediaAssets).doc(mediaId),
        data: {
          id: mediaId,
          ownerUserId,
          eventId,
          questionId: qId,
          teamId: null,
          kind: 'QUESTION_IMAGE',
          mimeType: 'image/svg+xml',
          originalName: diag.fileName,
          sizeBytes: svgBuf.length,
          width: diag.width,
          height: diag.height,
          focalX: 50,
          focalY: 50,
          storageKey,
          storageProvider: mediaDir ? 'local' : 'inline_svg',
          storagePath: null,
          inlineSvg: diag.svg,
          createdAt,
        },
      });
      images.push({
        id: mediaId,
        url: `/api/media/${mediaId}`,
        mimeType: 'image/svg+xml',
        width: diag.width,
        height: diag.height,
        originalName: diag.fileName,
        focalX: 50,
        focalY: 50,
      });
    }

    ops.push({
      kind: 'set',
      ref: db.collection(COLLECTIONS.questions).doc(qId),
      data: {
        id: qId,
        eventId,
        category: q.category,
        difficulty: q.difficulty,
        questionType: 'MCQ',
        prompt: q.prompt,
        options: q.options,
        correctAnswer: q.correctAnswer,
        explanation: q.explanation,
        images,
        usedInRoundId: null,
        skippedAt: null,
        skippedInStage: null,
        isRecoveryPool: false,
        createdAt,
      },
    });
    insertedCount += 1;
  }

  if (includeRecoveryPool && existingRecoveryCount === 0) {
    const now = new Date().toISOString();
    for (const [topic, prompt, opts, ans, exp] of ELECTRONIC_RECOVERY_POOL) {
      const recId = `rec_${crypto.randomUUID()}`;
      ops.push({
        kind: 'set',
        ref: db.collection(COLLECTIONS.questions).doc(recId),
        data: {
          id: recId,
          eventId,
          category: topic,
          difficulty: 'MEDIUM',
          questionType: 'MCQ',
          prompt,
          options: opts,
          correctAnswer: ans,
          explanation: exp,
          images: [],
          usedInRoundId: null,
          skippedAt: null,
          skippedInStage: null,
          isRecoveryPool: true,
          createdAt: now,
        },
      });
    }
  }

  if (ops.length > 0) {
    await commitChunkedBatch(db, ops);
  }

  return { insertedCount };
}
