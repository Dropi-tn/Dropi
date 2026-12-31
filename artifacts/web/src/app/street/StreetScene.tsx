import type { CSSProperties, ReactNode } from "react";
import { boxFaces, points, project, TILE, viewBox, wallMatrix, type Box } from "@workspace/ui/iso";

// The sign-in street (#646): a Tunisian street in isometric view, drawn in code. Back row of
// shops facing the road, the road with a crossing, a Dropi courier riding along it, and a
// low front row (planters, palms, lamps) so the rider stays in view. Painted back to front.
// Decorative only: the page says what it needs in words.

const c = (name: string) => `var(--color-${name})`;
const BACK_D = 3; // depth of the back row: shop fronts stand at y = 3
const FRONT = BACK_D;

/** A solid box: top, front and side faces in three tones. */
function Block({ box, top, front, side }: { box: Box; top: string; front: string; side: string }) {
  const f = boxFaces(box);
  return (
    <>
      <polygon points={f.side} fill={side} />
      <polygon points={f.front} fill={front} />
      <polygon points={f.top} fill={top} />
    </>
  );
}

/** A striped awning sloping out from the wall, with a valance along its edge. */
function Awning({ x0, x1, z, colors }: { x0: number; x1: number; z: number; colors: [string, string] }) {
  const n = Math.max(2, Math.round((x1 - x0) / 0.38));
  const step = (x1 - x0) / n;
  const out = FRONT + 0.75;
  const low = z - 0.55;
  return (
    <g>
      {Array.from({ length: n }, (_, i) => {
        const a = x0 + i * step;
        const b = a + step;
        return (
          <g key={i}>
            <polygon points={points([a, FRONT, z], [b, FRONT, z], [b, out, low], [a, out, low])} fill={colors[i % 2]} />
            <polygon
              points={points([a, out, low], [b, out, low], [b, out, low - 0.22], [a, out, low - 0.22])}
              fill={colors[i % 2]}
            />
          </g>
        );
      })}
      <polygon
        points={points([x0, out, low - 0.22], [x1, out, low - 0.22], [x1, out, low - 0.26], [x0, out, low - 0.26])}
        fill="rgb(0 0 0 / 0.12)"
      />
    </g>
  );
}

/** A sign standing out from the wall (in the plane x = at), drawn flat and mapped by one matrix. */
function BladeSign({ at, z, children }: { at: number; z: number; children: ReactNode }) {
  return (
    <g transform={wallMatrix([at, FRONT, z], "y")}>
      <rect x="2" y="-2" width="1.5" height="6" fill={c("ink")} />
      <rect x="3" y="2" width="18" height="18" rx="3" fill={c("street-wall")} stroke={c("ink")} strokeWidth="1.2" />
      <g transform="translate(12 11)">{children}</g>
    </g>
  );
}

const Bread = () => (
  <g>
    <ellipse rx="6.5" ry="3.6" fill={c("street-ochre")} stroke={c("street-ochre-deep")} strokeWidth="1" />
    <path d="M-3 -2.2l-1.2 4M0 -2.6l-1.2 4.6M3 -2.2l-1.2 4" stroke={c("street-ochre-deep")} strokeWidth="1" />
  </g>
);
const Cross = () => <path d="M-2 -6.5h4v4.5h4.5v4h-4.5v4.5h-4v-4.5h-4.5v-4h4.5z" fill={c("green")} />;
const Cup = () => (
  <g fill="none" stroke={c("street-terracotta-deep")} strokeWidth="1.4" strokeLinecap="round">
    <path d="M-5 -1h8v3a4 4 0 0 1-8 0z" fill={c("street-terracotta")} />
    <path d="M3 0.5h1.5a1.6 1.6 0 0 1 0 3.2H3" />
    <path d="M-2.5 -3.5c-1-1.2 1-2 0-3.2M0.5 -3.5c-1-1.2 1-2 0-3.2" strokeWidth="1" />
  </g>
);
const Fruit = () => (
  <g>
    <circle cx="-3" cy="1.5" r="3" fill={c("street-ochre")} />
    <circle cx="3" cy="1.5" r="3" fill={c("coral")} />
    <circle cx="0" cy="-2.5" r="3" fill={c("street-leaf")} />
  </g>
);

/** Facade elements, drawn flat in pixels: (0, 0) is the top left of the front wall. */
const Window = ({ u, v, w = 14, h = 18, frame = c("street-blue"), arch = false }: Record<string, number | string | boolean>) => {
  const [x, y, ww, hh] = [u as number, v as number, w as number, h as number];
  return (
    <g>
      <rect x={x} y={y} width={ww} height={hh} fill={c("street-glass")} rx={arch ? ww / 2 : 1} />
      <path
        d={`M${x} ${y + hh * 0.5}h${ww}M${x + ww / 2} ${y + (arch ? ww / 2 : 0)}v${hh - (arch ? ww / 2 : 0)}`}
        stroke={frame as string}
        strokeWidth="1.6"
      />
      <rect x={x} y={y} width={ww} height={hh} rx={arch ? ww / 2 : 1} fill="none" stroke={frame as string} strokeWidth="1.8" />
    </g>
  );
};

const Door = ({ u, h, w = 18, color = c("street-blue"), H }: { u: number; h: number; w?: number; color?: string; H: number }) => (
  <g>
    <path d={`M${u} ${H}v${-(h - w / 2)}a${w / 2} ${w / 2} 0 0 1 ${w} 0v${h - w / 2}z`} fill={color} />
    {[0.3, 0.55, 0.8].map((k) => (
      <g key={k} fill={c("street-wall")}>
        <circle cx={u + w * 0.3} cy={H - h * k} r="0.9" />
        <circle cx={u + w * 0.7} cy={H - h * k} r="0.9" />
      </g>
    ))}
  </g>
);

const Shopfront = ({ u, w, H, trim }: { u: number; w: number; H: number; trim: string }) => (
  <g>
    <rect x={u} y={H - 30} width={w} height={30} fill={c("street-glass")} />
    <path d={`M${u + w * 0.62} ${H - 30}v30`} stroke={trim} strokeWidth="2" />
    <rect x={u} y={H - 30} width={w} height={30} fill="none" stroke={trim} strokeWidth="2.2" />
    <rect x={u + w * 0.66} y={H - 26} width={w * 0.3} height={26} fill={trim} opacity="0.85" />
  </g>
);

type Building = {
  x: number;
  w: number;
  h: number;
  wall: string;
  side: string;
  roof: string;
  facade: (W: number, H: number) => ReactNode;
  sideWindows?: boolean;
  extra?: ReactNode; // awnings, signs: painted after the walls
};

const BUILDINGS: Building[] = [
  {
    // A white house with a blue door and window grilles.
    x: -1.8,
    w: 3.2,
    h: 4.4,
    wall: c("street-wall"),
    side: c("street-wall-shade"),
    roof: c("paper-deep"),
    facade: (W, H) => (
      <>
        <Door u={W * 0.18} h={46} w={22} H={H} />
        <Window u={W * 0.62} v={H - 46} w={16} h={22} />
        <Window u={W * 0.16} v={18} w={14} h={20} arch />
        <Window u={W * 0.6} v={18} w={14} h={20} arch />
      </>
    ),
    sideWindows: true,
  },
  {
    x: 2,
    w: 3,
    h: 3.1,
    wall: c("street-ochre"),
    side: c("street-ochre-deep"),
    roof: c("street-sand-deep"),
    facade: (W, H) => (
      <>
        <Shopfront u={6} w={W - 12} H={H} trim={c("street-terracotta-deep")} />
        <rect x="6" y="10" width={W - 12} height="4" fill={c("street-terracotta-deep")} opacity="0.6" />
      </>
    ),
    extra: (
      <>
        <Awning x0={2.15} x1={4.85} z={1.95} colors={[c("coral"), c("street-wall")]} />
        <BladeSign at={4.7} z={2.9}>
          <Bread />
        </BladeSign>
      </>
    ),
  },
  {
    x: 5.6,
    w: 3.2,
    h: 5.3,
    wall: c("street-wall"),
    side: c("street-wall-shade"),
    roof: c("paper-deep"),
    facade: (W, H) => (
      <>
        <Shopfront u={6} w={W - 12} H={H} trim={c("green")} />
        <rect x="0" y={H - 40} width={W} height="5" fill={c("green")} />
        {[16, 50].map((v) => (
          <g key={v}>
            <Window u={W * 0.14} v={v} w={16} h={20} frame={c("green")} />
            <Window u={W * 0.6} v={v} w={16} h={20} frame={c("green")} />
          </g>
        ))}
      </>
    ),
    sideWindows: true,
    extra: (
      <BladeSign at={8.6} z={3.6}>
        <Cross />
      </BladeSign>
    ),
  },
  {
    x: 9.4,
    w: 3.2,
    h: 3.4,
    wall: c("street-terracotta"),
    side: c("street-terracotta-deep"),
    roof: c("street-sand-deep"),
    facade: (W, H) => (
      <>
        <Window u={8} v={H - 40} w={20} h={30} frame={c("street-wall")} arch />
        <Door u={W - 32} h={36} w={20} color={c("green-dark")} H={H} />
      </>
    ),
    extra: (
      <>
        <Awning x0={9.55} x1={12.45} z={2.2} colors={[c("green"), c("lime")]} />
        <BladeSign at={12.4} z={3.2}>
          <Cup />
        </BladeSign>
      </>
    ),
  },
  {
    x: 13,
    w: 3,
    h: 4,
    wall: c("street-wall"),
    side: c("street-wall-shade"),
    roof: c("paper-deep"),
    facade: (W, H) => (
      <>
        <Shopfront u={5} w={W - 10} H={H} trim={c("street-blue")} />
        <rect x={W * 0.12} y="14" width="10" height="22" fill={c("street-blue")} />
        <rect x={W * 0.12 + 12} y="14" width="10" height="22" fill={c("street-glass")} />
        <rect x={W * 0.12 + 24} y="14" width="10" height="22" fill={c("street-blue")} />
      </>
    ),
    extra: (
      <>
        <Awning x0={13.15} x1={15.85} z={2.1} colors={[c("street-blue"), c("street-wall")]} />
        <BladeSign at={15.8} z={3.1}>
          <Fruit />
        </BladeSign>
      </>
    ),
  },
  {
    x: 16.4,
    w: 3.2,
    h: 6.4,
    wall: c("street-sand"),
    side: c("street-sand-deep"),
    roof: c("street-wall-shade"),
    facade: (W, H) => (
      <>
        {[14, 46, 78, 110].map((v) => (
          <g key={v}>
            <Window u={W * 0.14} v={v} w={14} h={20} />
            <Window u={W * 0.58} v={v} w={14} h={20} />
          </g>
        ))}
        <Door u={W * 0.35} h={30} w={18} color={c("street-blue-deep")} H={H} />
      </>
    ),
    sideWindows: true,
  },
];

function BuildingView({ b }: { b: Building }) {
  const W = b.w * TILE;
  const H = b.h * TILE;
  const box = { x: b.x, y: 0, w: b.w, d: BACK_D, h: b.h };
  return (
    <>
      <Block box={box} top={b.roof} front={b.wall} side={b.side} />
      {/* A parapet: the roof's rim in the wall colour. */}
      <polygon
        points={points(
          [b.x + 0.15, 0.15, b.h],
          [b.x + b.w - 0.15, 0.15, b.h],
          [b.x + b.w - 0.15, BACK_D - 0.15, b.h],
          [b.x + 0.15, BACK_D - 0.15, b.h],
        )}
        fill={b.wall}
        opacity="0.55"
      />
      <g transform={wallMatrix([b.x, FRONT, b.h])}>{b.facade(W, H)}</g>
      {b.sideWindows && (
        <g transform={wallMatrix([b.x + b.w, 0, b.h], "y")} opacity="0.8">
          <Window u={BACK_D * TILE * 0.3} v={18} w={12} h={18} frame={c("street-blue-deep")} />
        </g>
      )}
      {b.extra}
    </>
  );
}

/** A round tree in a low planter. */
function Tree({ x, y, planter = true }: { x: number; y: number; planter?: boolean }) {
  const [cx, cy] = project(x + 0.3, y + 0.3, 1.6);
  return (
    <g>
      {planter && (
        <Block
          box={{ x: x - 0.1, y: y - 0.1, w: 0.8, d: 0.8, h: 0.4 }}
          top={c("street-trunk")}
          front={c("street-sand-deep")}
          side={c("street-sand")}
        />
      )}
      <Block
        box={{ x: x + 0.24, y: y + 0.24, w: 0.12, d: 0.12, h: 1.3, z: 0.4 }}
        top={c("street-trunk")}
        front={c("street-trunk")}
        side={c("street-trunk")}
      />
      <circle cx={cx} cy={cy} r="15" fill={c("street-leaf-deep")} />
      <circle cx={cx - 3} cy={cy - 4} r="11" fill={c("street-leaf")} />
      <circle cx={cx - 6} cy={cy - 7} r="4" fill={c("lime")} opacity="0.5" />
    </g>
  );
}

/** A date palm: a leaning trunk and a crown of fronds. */
function Palm({ x, y }: { x: number; y: number }) {
  const [bx, by] = project(x, y, 0);
  const [tx, ty] = project(x + 0.2, y - 0.2, 3.2);
  return (
    <g>
      <path
        d={`M${bx - 2} ${by} Q${bx + 6} ${(by + ty) / 2} ${tx} ${ty} L${tx + 3} ${ty + 1} Q${bx + 9} ${(by + ty) / 2} ${bx + 3} ${by}z`}
        fill={c("street-trunk")}
      />
      {[-150, -110, -70, -30, 10, 200].map((deg) => {
        const r = (deg * Math.PI) / 180;
        const ex = tx + Math.cos(r) * 22;
        const ey = ty + Math.sin(r) * 12 + 6;
        return (
          <path
            key={deg}
            d={`M${tx} ${ty} Q${(tx + ex) / 2} ${Math.min(ty, ey) - 8} ${ex} ${ey}`}
            stroke={c("street-leaf-deep")}
            strokeWidth="4"
            strokeLinecap="round"
            fill="none"
          />
        );
      })}
    </g>
  );
}

function Lamp({ x, y }: { x: number; y: number }) {
  const [hx, hy] = project(x, y, 2.4);
  return (
    <g>
      <Block box={{ x, y, w: 0.08, d: 0.08, h: 2.4 }} top={c("ink")} front={c("ink")} side={c("green-dark")} />
      <circle cx={hx} cy={hy} r="3.2" fill={c("lime")} stroke={c("ink")} strokeWidth="1" />
    </g>
  );
}

/** The café's table and two chairs on the pavement. */
function CafeTable({ x, y }: { x: number; y: number }) {
  return (
    <g>
      <Block
        box={{ x: x - 0.25, y, w: 0.18, d: 0.18, h: 0.38, z: 0.15 }}
        top={c("green")}
        front={c("green")}
        side={c("green-dark")}
      />
      <Block
        box={{ x: x + 0.55, y, w: 0.18, d: 0.18, h: 0.38, z: 0.15 }}
        top={c("green")}
        front={c("green")}
        side={c("green-dark")}
      />
      <Block
        box={{ x: x + 0.1, y: y - 0.05, w: 0.08, d: 0.08, h: 0.5, z: 0.15 }}
        top={c("ink")}
        front={c("ink")}
        side={c("ink")}
      />
      <polygon
        points={points(
          [x - 0.1, y - 0.25, 0.68],
          [x + 0.4, y - 0.25, 0.68],
          [x + 0.4, y + 0.25, 0.68],
          [x - 0.1, y + 0.25, 0.68],
        )}
        fill={c("street-wall")}
      />
    </g>
  );
}

function Crates({ x, y }: { x: number; y: number }) {
  return (
    <g>
      {[0, 0.62].map((dx, i) => {
        const [fx, fy] = project(x + dx + 0.27, y + 0.27, 0.5);
        return (
          <g key={dx}>
            <Block
              box={{ x: x + dx, y, w: 0.55, d: 0.55, h: 0.35, z: 0.15 }}
              top={c("street-trunk")}
              front={c("street-ochre-deep")}
              side={c("street-trunk")}
            />
            {[-4, 0, 4].map((o) => (
              <circle key={o} cx={fx + o} cy={fy + (o === 0 ? -1.5 : 0)} r="2.6" fill={i ? c("coral") : c("street-ochre")} />
            ))}
          </g>
        );
      })}
    </g>
  );
}

/** The road: asphalt, a dashed centre line and a zebra crossing, between two pavements. */
function Road() {
  const dashes = Array.from({ length: 13 }, (_, i) => -2.6 + i * 1.8);
  return (
    <g>
      <Block
        box={{ x: -3, y: FRONT, w: 24, d: 1.2, h: 0.15 }}
        top={c("street-sand")}
        front={c("street-sand-deep")}
        side={c("street-sand-deep")}
      />
      <polygon points={points([-3, 4.2, 0], [21, 4.2, 0], [21, 7.4, 0], [-3, 7.4, 0])} fill={c("street-asphalt")} />
      <polygon points={points([-3, 4.2, 0], [21, 4.2, 0], [21, 4.32, 0], [-3, 4.32, 0])} fill={c("street-asphalt-deep")} />
      {dashes.map((x) => (
        <polygon
          key={x}
          points={points([x, 5.76, 0], [x + 0.85, 5.76, 0], [x + 0.85, 5.86, 0], [x, 5.86, 0])}
          fill={c("paper")}
          opacity="0.85"
        />
      ))}
      {Array.from({ length: 6 }, (_, i) => 4.45 + i * 0.5).map((y) => (
        <polygon key={y} points={points([6.7, y, 0], [8.3, y, 0], [8.3, y + 0.28, 0], [6.7, y + 0.28, 0])} fill={c("paper")} />
      ))}
    </g>
  );
}

/** The Dropi courier, drawn side-on in pixels (u forward, v down, wheels on v = 0). */
function RiderProfile({ shade = false }: { shade?: boolean }) {
  const body = shade ? c("green-dark") : c("green");
  const jacket = shade ? c("street-terracotta-deep") : c("coral");
  const box = shade ? c("street-leaf") : c("lime");
  return (
    <g strokeLinecap="round" strokeLinejoin="round">
      <rect x="-24" y="-44" width="20" height="18" rx="2" fill={box} stroke={c("green-dark")} strokeWidth="1.2" />
      {!shade && (
        <path
          d="M-14 -40l5 2.6v5.6l-5 2.6l-5-2.6v-5.6z M-19 -37.4l5 2.6l5-2.6 M-14 -34.8v5.6"
          fill="none"
          stroke={c("green-dark")}
          strokeWidth="1.1"
        />
      )}
      <path d="M-22 -12q0-14 12-14h12v14z" fill={body} />
      <rect x="-16" y="-13" width="28" height="5" rx="2" fill={c("green-dark")} />
      <path d="M10 -10l6-24" stroke={body} strokeWidth="4.5" />
      <path d="M13 -35h7" stroke={c("ink")} strokeWidth="3" />
      <path d="M8 -6q7-12 14 0" fill="none" stroke={body} strokeWidth="3.5" />
      <circle cx="18" cy="-28" r="2.2" fill={c("lime")} />
      {/* rider */}
      <path d="M-2 -30l9 6v12" fill="none" stroke={c("ink")} strokeWidth="5" />
      <path d="M-2 -30l3 -16" stroke={jacket} strokeWidth="10" />
      <path d="M2 -43l12 7" stroke={jacket} strokeWidth="4.5" />
      <circle cx="3" cy="-54" r="7" fill={c("green-dark")} />
      <path d="M5 -57h5a3 3 0 0 1 0 6h-4" fill={shade ? c("green-dark") : c("lime")} />
      {/* wheels */}
      <circle cx="-14" cy="-6" r="6" fill={c("ink")} />
      <circle cx="15" cy="-6" r="6" fill={c("ink")} />
      <circle cx="-14" cy="-6" r="2" fill={c("street-wall-shade")} />
      <circle cx="15" cy="-6" r="2" fill={c("street-wall-shade")} />
    </g>
  );
}

const RIDE_START = -4;
const RIDE_LANE = 6.6;
const [rideX, rideY] = project(24, 0, 0).map((v, i) => v - project(0, 0, 0)[i]);

function Rider() {
  const [sx, sy] = project(RIDE_START + 0.2, RIDE_LANE + 0.6, 0);
  const shadeShift = project(0, -0.4, 0);
  const near = wallMatrix([RIDE_START, RIDE_LANE, 0]);
  return (
    <g
      className="street-ride"
      style={{ "--ride-x": `${rideX.toFixed(1)}px`, "--ride-y": `${rideY.toFixed(1)}px` } as CSSProperties}
    >
      <ellipse cx={sx} cy={sy} rx="26" ry="7" fill="rgb(0 0 0 / 0.22)" />
      <g className="street-bob">
        {/* The far side first, one step back across the street: the drawing gets thickness. */}
        <g transform={`translate(${shadeShift[0].toFixed(2)} ${shadeShift[1].toFixed(2)})`}>
          <g transform={near}>
            <g transform="scale(0.85)">
              <RiderProfile shade />
            </g>
          </g>
        </g>
        <g transform={near}>
          <g transform="scale(0.85)">
            <RiderProfile />
          </g>
        </g>
      </g>
    </g>
  );
}

const VIEW = viewBox(
  [
    [-0.5, 0, 6.4],
    [18.5, 0, 6.4],
    [-0.5, 9.4, 0],
    [18.5, 9.4, 0],
  ],
  4,
);

/** The whole street. `className` sizes it; the whole street shows, centred in its box (never stretched or cropped). */
export function StreetScene({ className }: { className?: string }) {
  const [sunX, sunY] = project(15, -4, 5);
  return (
    <svg viewBox={VIEW} preserveAspectRatio="xMidYMid meet" className={className} aria-hidden="true" focusable="false">
      <circle cx={sunX} cy={sunY} r="46" fill={c("lime")} opacity="0.55" />
      {BUILDINGS.map((b, i) => (
        <g key={b.x} className="street-rise" style={{ animationDelay: `${i * 110}ms` }}>
          <BuildingView b={b} />
        </g>
      ))}
      <Road />
      <g className="street-rise" style={{ animationDelay: "700ms" }}>
        <Lamp x={1.4} y={3.6} />
        <CafeTable x={10.4} y={3.6} />
        <Crates x={13.4} y={3.35} />
        <Lamp x={12.9} y={3.6} />
      </g>
      <Rider />
      <g className="street-rise" style={{ animationDelay: "800ms" }}>
        <Block
          box={{ x: -3, y: 7.4, w: 24, d: 1.2, h: 0.15 }}
          top={c("street-sand")}
          front={c("street-sand-deep")}
          side={c("street-sand-deep")}
        />
        <Lamp x={5} y={7.9} />
        <Tree x={-0.6} y={8.9} />
        <Palm x={3.6} y={9.2} />
        <Tree x={7.4} y={8.9} />
        <Lamp x={11} y={7.9} />
        <Palm x={13.6} y={9.2} />
        <Tree x={16.4} y={8.9} />
      </g>
    </svg>
  );
}
