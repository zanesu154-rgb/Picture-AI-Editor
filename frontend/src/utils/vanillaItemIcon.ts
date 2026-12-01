/**
 * Procedural crisp 16x16 pixel-art style icons for vanilla Minecraft recipe items
 * when vanilla textures are not bundled inside an add-on .mcaddon package.
 */

type ShapeKind =
  | 'ingot'
  | 'block'
  | 'dust'
  | 'button'
  | 'lever'
  | 'torch'
  | 'dye'
  | 'gem'
  | 'ball'
  | 'bottle'
  | 'bucket'
  | 'minecart'
  | 'hopper'
  | 'furnace'
  | 'glass'
  | 'paper'
  | 'compass'
  | 'shears'
  | 'hoe'
  | 'flint'
  | 'chain'
  | 'rod'
  | 'comb';

interface VanillaSpec {
  shape: ShapeKind;
  c1: string; // main color
  c2: string; // highlight
  c3: string; // shadow / border
}

const SPECS: Record<string, VanillaSpec> = {
  iron_ingot: { shape: 'ingot', c1: '#d8d8d8', c2: '#ffffff', c3: '#7a7a7a' },
  gold_ingot: { shape: 'ingot', c1: '#f6d247', c2: '#fff3a1', c3: '#a87616' },
  copper_ingot: { shape: 'ingot', c1: '#d87a56', c2: '#f2a885', c3: '#874129' },
  diamond: { shape: 'gem', c1: '#4aedd9', c2: '#b8fff6', c3: '#1e9c92' },
  coal: { shape: 'gem', c1: '#35353a', c2: '#5c5c66', c3: '#16161a' },
  redstone: { shape: 'dust', c1: '#e02424', c2: '#ff7070', c3: '#7d0e0e' },
  white_wool: { shape: 'block', c1: '#ececec', c2: '#ffffff', c3: '#b8b8b8' },
  oak_planks: { shape: 'block', c1: '#b8945f', c2: '#cfa972', c3: '#7b5c34' },
  iron_block: { shape: 'block', c1: '#dedede', c2: '#f8f8f8', c3: '#9a9a9a' },
  copper_block: { shape: 'block', c1: '#c86c4b', c2: '#e28f6c', c3: '#8a422b' },
  glass: { shape: 'glass', c1: '#c8ecfa', c2: '#ffffff', c3: '#7ab6cc' },
  furnace: { shape: 'furnace', c1: '#858585', c2: '#a8a8a8', c3: '#4a4a4a' },
  hopper: { shape: 'hopper', c1: '#5a5a5e', c2: '#82828a', c3: '#323236' },
  minecart: { shape: 'minecart', c1: '#8e8e94', c2: '#c2c2ca', c3: '#44444a' },
  wooden_button: { shape: 'button', c1: '#b58f58', c2: '#d2ac73', c3: '#6f5129' },
  stone_button: { shape: 'button', c1: '#8c8c8c', c2: '#b2b2b2', c3: '#555555' },
  lever: { shape: 'lever', c1: '#9c7848', c2: '#7a7a7a', c3: '#4c381f' },
  torch: { shape: 'torch', c1: '#ffb92e', c2: '#fff28c', c3: '#7c5328' },
  redstone_torch: { shape: 'torch', c1: '#e62222', c2: '#ff8a8a', c3: '#7c5328' },
  red_dye: { shape: 'dye', c1: '#d93025', c2: '#ff6f61', c3: '#7a1510' },
  blue_dye: { shape: 'dye', c1: '#2e5cd1', c2: '#6b94ff', c3: '#18337a' },
  light_blue_dye: { shape: 'dye', c1: '#4db8e8', c2: '#9ce0ff', c3: '#257096' },
  slime_ball: { shape: 'ball', c1: '#72c95b', c2: '#b2f29b', c3: '#3f7d30' },
  honey_bottle: { shape: 'bottle', c1: '#f0a61d', c2: '#ffd966', c3: '#9e5e08' },
  glass_bottle: { shape: 'bottle', c1: '#c8e8f5', c2: '#ffffff', c3: '#6e9ab0' },
  honeycomb: { shape: 'comb', c1: '#f0a820', c2: '#ffd966', c3: '#a6620a' },
  bucket: { shape: 'bucket', c1: '#c8c8ce', c2: '#f0f0f5', c3: '#686870' },
  compass: { shape: 'compass', c1: '#9c9ca6', c2: '#e63228', c3: '#42424a' },
  shears: { shape: 'shears', c1: '#d0d0d8', c2: '#ffffff', c3: '#6e6e78' },
  iron_hoe: { shape: 'hoe', c1: '#d0d0d8', c2: '#ffffff', c3: '#7c5328' },
  flint_and_steel: { shape: 'flint', c1: '#c8c8d0', c2: '#404048', c3: '#686872' },
  iron_chain: { shape: 'chain', c1: '#4c5666', c2: '#8a98ad', c3: '#262c36' },
  lightning_rod: { shape: 'rod', c1: '#d07450', c2: '#f2a482', c3: '#7d3a22' },
  paper: { shape: 'paper', c1: '#f2f2f2', c2: '#ffffff', c3: '#a8a8b2' },
};

function px(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  u: number,
  gx: number,
  gy: number,
  gw: number,
  gh: number,
  color: string
) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(ox + gx * u), Math.round(oy + gy * u), Math.max(1, Math.round(gw * u)), Math.max(1, Math.round(gh * u)));
}

export function drawVanillaItemIcon(
  ctx: CanvasRenderingContext2D,
  itemShort: string,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const spec = SPECS[itemShort];
  const s = Math.min(w, h);
  const ox = x + (w - s) / 2;
  const oy = y + (h - s) / 2;
  const u = s / 16;

  if (!spec) {
    px(ctx, ox, oy, u, 2, 2, 12, 12, '#64748b');
    px(ctx, ox, oy, u, 3, 3, 10, 10, '#94a3b8');
    return;
  }

  const { shape, c1, c2, c3 } = spec;
  switch (shape) {
    case 'ingot':
      px(ctx, ox, oy, u, 2, 7, 12, 5, c3);
      px(ctx, ox, oy, u, 3, 5, 10, 6, c1);
      px(ctx, ox, oy, u, 4, 4, 8, 3, c2);
      break;
    case 'block':
      px(ctx, ox, oy, u, 2, 2, 12, 12, c3);
      px(ctx, ox, oy, u, 3, 3, 10, 10, c1);
      px(ctx, ox, oy, u, 3, 3, 10, 3, c2);
      px(ctx, ox, oy, u, 3, 7, 10, 1, c3);
      break;
    case 'glass':
      px(ctx, ox, oy, u, 2, 2, 12, 12, c3);
      px(ctx, ox, oy, u, 3, 3, 10, 10, 'rgba(200,236,250,0.45)');
      px(ctx, ox, oy, u, 4, 4, 3, 2, c2);
      px(ctx, ox, oy, u, 9, 9, 3, 2, c2);
      break;
    case 'furnace':
      px(ctx, ox, oy, u, 2, 2, 12, 12, c3);
      px(ctx, ox, oy, u, 3, 3, 10, 10, c1);
      px(ctx, ox, oy, u, 4, 4, 8, 3, '#222226');
      px(ctx, ox, oy, u, 4, 9, 8, 3, '#222226');
      px(ctx, ox, oy, u, 5, 10, 6, 2, '#f97316');
      break;
    case 'dust':
      px(ctx, ox, oy, u, 4, 7, 8, 5, c3);
      px(ctx, ox, oy, u, 5, 5, 6, 6, c1);
      px(ctx, ox, oy, u, 6, 6, 3, 2, c2);
      px(ctx, ox, oy, u, 3, 10, 2, 2, c1);
      px(ctx, ox, oy, u, 11, 9, 2, 2, c1);
      break;
    case 'gem':
      px(ctx, ox, oy, u, 4, 3, 8, 10, c3);
      px(ctx, ox, oy, u, 3, 5, 10, 6, c1);
      px(ctx, ox, oy, u, 5, 4, 4, 4, c2);
      break;
    case 'button':
      px(ctx, ox, oy, u, 3, 6, 10, 5, c3);
      px(ctx, ox, oy, u, 4, 6, 8, 4, c1);
      px(ctx, ox, oy, u, 4, 6, 8, 1, c2);
      break;
    case 'lever':
      px(ctx, ox, oy, u, 4, 10, 8, 4, c2);
      px(ctx, ox, oy, u, 5, 11, 6, 2, '#55555a');
      px(ctx, ox, oy, u, 7, 3, 2, 8, c3);
      px(ctx, ox, oy, u, 8, 3, 2, 7, c1);
      break;
    case 'torch':
      px(ctx, ox, oy, u, 7, 6, 2, 8, c3);
      px(ctx, ox, oy, u, 6, 3, 4, 4, c1);
      px(ctx, ox, oy, u, 7, 3, 2, 2, c2);
      break;
    case 'dye':
      px(ctx, ox, oy, u, 4, 5, 8, 7, c3);
      px(ctx, ox, oy, u, 5, 4, 6, 7, c1);
      px(ctx, ox, oy, u, 6, 5, 3, 2, c2);
      break;
    case 'ball':
      px(ctx, ox, oy, u, 4, 4, 8, 8, c3);
      px(ctx, ox, oy, u, 5, 5, 6, 6, c1);
      px(ctx, ox, oy, u, 6, 5, 2, 2, c2);
      break;
    case 'bottle':
      px(ctx, ox, oy, u, 6, 2, 4, 2, '#9c7848');
      px(ctx, ox, oy, u, 6, 4, 4, 2, '#9ec5d6');
      px(ctx, ox, oy, u, 4, 6, 8, 8, c3);
      px(ctx, ox, oy, u, 5, 7, 6, 6, c1);
      px(ctx, ox, oy, u, 6, 8, 2, 3, c2);
      break;
    case 'comb':
      px(ctx, ox, oy, u, 3, 4, 10, 8, c3);
      px(ctx, ox, oy, u, 4, 5, 8, 6, c1);
      px(ctx, ox, oy, u, 5, 6, 2, 2, c2);
      px(ctx, ox, oy, u, 9, 7, 2, 2, c2);
      break;
    case 'bucket':
      px(ctx, ox, oy, u, 3, 4, 10, 9, c3);
      px(ctx, ox, oy, u, 4, 5, 8, 7, c1);
      px(ctx, ox, oy, u, 4, 4, 8, 2, c2);
      break;
    case 'hopper':
      px(ctx, ox, oy, u, 2, 3, 12, 4, c1);
      px(ctx, ox, oy, u, 4, 7, 8, 3, c3);
      px(ctx, ox, oy, u, 6, 10, 4, 4, c1);
      px(ctx, ox, oy, u, 3, 3, 10, 1, c2);
      break;
    case 'minecart':
      px(ctx, ox, oy, u, 2, 6, 12, 6, c3);
      px(ctx, ox, oy, u, 3, 6, 10, 5, c1);
      px(ctx, ox, oy, u, 4, 7, 8, 2, '#2d2d34');
      px(ctx, ox, oy, u, 3, 6, 10, 1, c2);
      break;
    case 'compass':
      px(ctx, ox, oy, u, 3, 3, 10, 10, c3);
      px(ctx, ox, oy, u, 4, 4, 8, 8, c1);
      px(ctx, ox, oy, u, 5, 5, 6, 6, '#e2e8f0');
      px(ctx, ox, oy, u, 7, 5, 2, 4, c2);
      break;
    case 'shears':
      px(ctx, ox, oy, u, 4, 9, 3, 4, c3);
      px(ctx, ox, oy, u, 9, 9, 3, 4, c3);
      px(ctx, ox, oy, u, 5, 3, 2, 7, c1);
      px(ctx, ox, oy, u, 9, 3, 2, 7, c2);
      px(ctx, ox, oy, u, 6, 7, 4, 2, c3);
      break;
    case 'hoe':
      px(ctx, ox, oy, u, 4, 11, 2, 2, c3);
      px(ctx, ox, oy, u, 6, 9, 2, 2, c3);
      px(ctx, ox, oy, u, 8, 7, 2, 2, c3);
      px(ctx, ox, oy, u, 10, 5, 2, 2, c3);
      px(ctx, ox, oy, u, 6, 3, 6, 2, c1);
      px(ctx, ox, oy, u, 10, 3, 2, 3, c2);
      break;
    case 'flint':
      px(ctx, ox, oy, u, 3, 4, 6, 7, c1);
      px(ctx, ox, oy, u, 5, 6, 2, 3, '#1e293b');
      px(ctx, ox, oy, u, 9, 7, 4, 5, c2);
      break;
    case 'chain':
      px(ctx, ox, oy, u, 6, 2, 4, 5, c3);
      px(ctx, ox, oy, u, 7, 3, 2, 3, c2);
      px(ctx, ox, oy, u, 6, 6, 4, 4, c1);
      px(ctx, ox, oy, u, 6, 9, 4, 5, c3);
      px(ctx, ox, oy, u, 7, 10, 2, 3, c2);
      break;
    case 'rod':
      px(ctx, ox, oy, u, 6, 2, 4, 3, c2);
      px(ctx, ox, oy, u, 7, 5, 2, 9, c1);
      px(ctx, ox, oy, u, 6, 12, 4, 2, c3);
      break;
    case 'paper':
      px(ctx, ox, oy, u, 3, 2, 10, 12, c3);
      px(ctx, ox, oy, u, 4, 3, 8, 10, c1);
      px(ctx, ox, oy, u, 5, 5, 6, 1, c3);
      px(ctx, ox, oy, u, 5, 8, 6, 1, c3);
      px(ctx, ox, oy, u, 5, 11, 4, 1, c3);
      break;
  }
}
