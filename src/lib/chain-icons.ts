import { getAddress } from "viem";
// Chain logos for badges. Robinhood ships with the app; the rest use DefiLlama's chain icon CDN.
// A logo that fails to load is simply hidden, leaving the chain name.
const LLAMA = (name: string) => `https://icons.llamao.fi/icons/chains/rsz_${name}.jpg`;

// Bundled with the app (no external request): Ethereum, Robinhood, BNB Chain, Polygon, Avalanche.
export const CHAIN_ICONS: Record<number, string> = {
  1: "/icons/chains/1.svg",
  4663: "/robinhood-logo-transparent.png",
  56: "/icons/chains/56.svg",
  8453: LLAMA("base"),
  42161: LLAMA("arbitrum"),
  137: "/icons/chains/137.svg",
  43114: "/icons/chains/43114.svg",
  10: LLAMA("optimism"),
  999: LLAMA("hyperliquid"),
  143: LLAMA("monad"),
  5000: LLAMA("mantle"),
  59144: LLAMA("linea"),
  534352: LLAMA("scroll"),
  100: LLAMA("gnosis"),
  25: LLAMA("cronos"),
  98866: LLAMA("plume"),
  34443: LLAMA("mode"),
  57073: "/icons/chains/57073.png",
  99901: "/icons/chains/99901.png",
};

const BY_NAME: Record<string, number> = {
  ethereum: 1, "robinhood chain": 4663, robinhood: 4663, "bnb smart chain": 56, base: 8453, "arbitrum one": 42161,
  polygon: 137, "avalanche c-chain": 43114, "op mainnet": 10, hyperevm: 999, monad: 143, mantle: 5000,
  linea: 59144, scroll: 534352, gnosis: 100, cronos: 25, plume: 98866, mode: 34443, ink: 57073, elysium: 99901,
};

export function chainIconFor(chainId?: number | null, name?: string | null) {
  const id = chainId ?? (name ? BY_NAME[name.toLowerCase()] : undefined);
  return id ? CHAIN_ICONS[id] ?? null : null;
}

/** Short, recognisable chain label for badges ("Robinhood" instead of "Robinhood Chain"). */
export function shortChainName(name: string) {
  return name.replace(/ Chain$/, "").replace(/ C-Chain$/, "").replace(/^OP Mainnet$/, "Optimism").replace(/^Arbitrum One$/, "Arbitrum").replace(/^BNB Smart Chain$/, "BNB Chain");
}

/** Explorer name for "View token on …" links. */
export function explorerName(url: string) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (host === "etherscan.io") return "Etherscan";
    if (host.endsWith("blockscout.com") && host.includes("robinhood")) return "Robinhood Explorer";
    const base = host.split(".").slice(-2, -1)[0] ?? host;
    return base.charAt(0).toUpperCase() + base.slice(1);
  } catch {
    return "explorer";
  }
}

// Bundled token logos (cryptocurrency-icons, CC0) by symbol; USDG uses its issuer's logo.
const TOKEN_ICONS: Record<string, string> = {
  ETH: "/icons/tokens/ETH.svg",
  WETH: "/icons/tokens/ETH.svg",
  USDC: "/icons/tokens/USDC.svg",
  USDT: "/icons/tokens/USDT.svg",
  USDT0: "/icons/tokens/USDT.svg",
  BNB: "/icons/tokens/BNB.svg",
  AVAX: "/icons/tokens/AVAX.svg",
  POL: "/icons/tokens/POL.svg",
  MATIC: "/icons/tokens/POL.svg",
  KBTC: "/icons/tokens/kBTC.svg",
  WSPCXX: "https://storage.googleapis.com/files.stockscan.io/icons-stock/SPCX.webp",
  USDG: "https://424565.fs1.hubspotusercontent-na1.net/hubfs/424565/GDN_USDG_Token_32x32.png",
};

// Open token-logo sources keyed by chain: DEX Screener's token image CDN and the Trust Wallet assets repo.
const DEXSCREENER_SLUG: Record<number, string> = {
  1: "ethereum", 4663: "robinhood", 56: "bsc", 8453: "base", 42161: "arbitrum", 137: "polygon", 43114: "avalanche",
  10: "optimism", 999: "hyperevm", 143: "monad", 5000: "mantle", 59144: "linea", 534352: "scroll", 100: "gnosischain",
  25: "cronos", 98866: "plume", 34443: "mode", 57073: "ink",
};
const TRUSTWALLET_SLUG: Record<number, string> = {
  1: "ethereum", 56: "smartchain", 8453: "base", 42161: "arbitrum", 137: "polygon", 43114: "avalanchec",
  10: "optimism", 5000: "mantle", 59144: "linea", 534352: "scroll", 100: "xdai", 25: "cronos",
};

const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

/** Logo URLs to try after a market's own image, best first. */
export function tokenLogoFallbacks(chainId?: number | null, address?: string | null, symbol?: string | null): string[] {
  const key = String(symbol || "").replace(/₮/g, "T").replace(/[^0-9a-z]/gi, "").toUpperCase();
  const out: string[] = [];
  if (TOKEN_ICONS[key]) out.push(TOKEN_ICONS[key]);
  const lower = String(address || "").toLowerCase();
  if (chainId && /^0x[0-9a-f]{40}$/.test(lower) && lower !== NATIVE) {
    if (DEXSCREENER_SLUG[chainId]) out.push(`https://dd.dexscreener.com/ds-data/tokens/${DEXSCREENER_SLUG[chainId]}/${lower}.png`);
    if (TRUSTWALLET_SLUG[chainId]) {
      try {
        out.push(`https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/${TRUSTWALLET_SLUG[chainId]}/assets/${getAddress(lower)}/logo.png`);
      } catch {
        // Not a valid address; skip.
      }
    }
  }
  return out;
}

// Brand accent per chain, used as a thin accent on badges so they sit with the cream/green UI.
const CHAIN_COLORS: Record<number, string> = {
  1: "#627EEA", 4663: "#2E9D3A", 56: "#D9A400", 8453: "#0052FF", 42161: "#2D74DA", 137: "#8247E5",
  43114: "#E84142", 10: "#FF0420", 999: "#3BA58B", 143: "#836EF9", 5000: "#1E1E1E", 59144: "#121212",
  534352: "#C78C3F", 100: "#3E6957", 25: "#0D2A63", 98866: "#E04F2B", 34443: "#B8A100", 57073: "#7132F5", 99901: "#2A8FA8",
};
export function chainColorFor(chainId?: number | null, name?: string | null) {
  const id = chainId ?? (name ? BY_NAME[name.toLowerCase()] : undefined);
  return (id && CHAIN_COLORS[id]) || "#6b766d";
}
