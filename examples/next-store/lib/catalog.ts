export interface Product {
  slug: string;
  name: string;
  category: "audio" | "compute" | "peripherals";
  price: number;
  blurb: string;
  swatches: string[];
  stock: number;
}

const CATALOG: Product[] = [
  { slug: "ridge-dac", name: "Ridge DAC", category: "audio", price: 249, blurb: "Balanced desktop DAC with dual clocks.", swatches: ["#2f3640", "#c0c8d0"], stock: 12 },
  { slug: "meadow-amp", name: "Meadow Amp", category: "audio", price: 329, blurb: "Class-A headphone amplifier.", swatches: ["#1e272e", "#f5f6fa"], stock: 4 },
  { slug: "corolla-iem", name: "Corolla IEM", category: "audio", price: 189, blurb: "Triple-driver in-ear monitors.", swatches: ["#8e44ad", "#2c3e50", "#c23616"], stock: 30 },
  { slug: "brook-bridge", name: "Brook Bridge", category: "audio", price: 99, blurb: "Streaming bridge with AirPlay and Roon.", swatches: ["#353b48"], stock: 0 },
  { slug: "fell-mini", name: "Fell Mini", category: "compute", price: 599, blurb: "Fanless mini PC, 32GB, dual 10GbE.", swatches: ["#2f3640", "#dcdde1"], stock: 7 },
  { slug: "tarn-nas", name: "Tarn NAS", category: "compute", price: 899, blurb: "Four-bay NAS with ECC memory.", swatches: ["#1e272e"], stock: 3 },
  { slug: "gill-hub", name: "Gill Hub", category: "compute", price: 149, blurb: "Thunderbolt 5 hub, 3x display out.", swatches: ["#718093", "#f5f6fa"], stock: 21 },
  { slug: "scar-kvm", name: "Scar KVM", category: "compute", price: 279, blurb: "Dual-host KVM with EDID emulation.", swatches: ["#2f3640"], stock: 9 },
  { slug: "moss-board", name: "Moss Board", category: "peripherals", price: 179, blurb: "Low-profile split keyboard, hot-swap.", swatches: ["#44bd32", "#2f3640", "#f5f6fa"], stock: 16 },
  { slug: "beck-mouse", name: "Beck Mouse", category: "peripherals", price: 89, blurb: "58g wireless mouse, 8k polling.", swatches: ["#e84118", "#2f3640"], stock: 40 },
  { slug: "howe-desk-pad", name: "Howe Desk Pad", category: "peripherals", price: 39, blurb: "Wool felt desk pad, 90x40.", swatches: ["#7f8fa6", "#e1b12c"], stock: 55 },
  { slug: "dale-stand", name: "Dale Stand", category: "peripherals", price: 129, blurb: "Machined monitor stand with drawer.", swatches: ["#dcdde1"], stock: 11 },
];

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function listProducts(filter: { category?: string; q?: string } = {}): Promise<Product[]> {
  await delay(40);
  return CATALOG.filter(
    (product) =>
      (!filter.category || product.category === filter.category) &&
      (!filter.q || `${product.name} ${product.blurb}`.toLowerCase().includes(filter.q.toLowerCase())),
  );
}

export async function getProduct(slug: string): Promise<Product | null> {
  await delay(40);
  return CATALOG.find((product) => product.slug === slug) ?? null;
}

export async function featured(): Promise<Product[]> {
  await delay(40);
  return [CATALOG[0], CATALOG[4], CATALOG[8], CATALOG[9]];
}

export const CATEGORIES = ["audio", "compute", "peripherals"] as const;
