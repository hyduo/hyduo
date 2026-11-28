// Privy for the Hyduo site. Wallet-only sign-in (site/API.md): external wallets — MetaMask, Rabby, WalletConnect, Coinbase —
// no email, no embedded wallet. Mounts once and publishes its state on window.PxPrivy plus a 'px-privy' event.
// The page (web/wallet.js) sets window.PRIVY_APP_ID first, from the engine's /api/config; no app id is carried here.
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { PrivyProvider, usePrivy, useWallets } from '@privy-io/react-auth';

function Bridge() {
  const { ready, authenticated, user, login, logout, getAccessToken } = usePrivy();
  const { wallets } = useWallets();
  // the wallet the person signed in with (an external one; there are no embedded wallets here)
  const addr = user?.wallet?.address || null;
  const wallet = wallets.find((w) => addr && w.address?.toLowerCase() === addr.toLowerCase()) || wallets[0] || null;
  useEffect(() => {
    window.PxPrivy = {
      ready, authenticated, login, logout,
      address: authenticated ? (addr || wallet?.address || null) : null,
      token: () => getAccessToken(),
      provider: () => (wallet ? wallet.getEthereumProvider() : Promise.reject(new Error('no wallet'))),
    };
    window.dispatchEvent(new CustomEvent('px-privy', { detail: window.PxPrivy }));
  }, [ready, authenticated, addr, wallet, getAccessToken]);
  return null;
}

// no blur anywhere: a plain dark overlay instead of Privy's blurred backdrop;
// build.mjs also strips every CSS blur() from the bundle (WalletConnect's shadow-DOM modal can't be reached from here).
// the sign-in window in Hyduo colours (ab-premium: ink panels, parchment text, the one magenta accent, a white primary)
const brand = document.createElement('style');
brand.textContent = `#privy-dialog,#privy-modal-content{--privy-border-radius-sm:2px !important;--privy-border-radius-md:2px !important;--privy-border-radius-mdlg:2px !important;--privy-border-radius-lg:2px !important;--privy-border-radius-full:9999px !important;--privy-color-background:#111114 !important;--privy-color-background-2:#18181C !important;--privy-color-background-3:#0C0C0E !important;--privy-color-foreground:#F2EEE6 !important;--privy-color-foreground-2:#F2EEE6 !important;--privy-color-foreground-3:#A9A59D !important;--privy-color-foreground-4:#7E7B75 !important;--privy-color-foreground-accent:#060607 !important;--privy-color-accent:#F2EEE6 !important;--privy-color-accent-light:#FFFFFF !important;--privy-color-accent-lightest:#2A1527 !important;--privy-color-accent-dark:#E6E1D8 !important;--privy-color-accent-darkest:#3A1A35 !important;--privy-color-success:#4FD69C !important;--privy-color-error:#FF5A5F !important;--privy-color-error-light:#2E1314 !important}
#privy-dialog,#privy-modal-content{font-family:"Mona Sans",system-ui,sans-serif}
#privy-dialog-backdrop{backdrop-filter:none !important;-webkit-backdrop-filter:none !important;background:rgba(6,6,7,.72) !important}
w3m-modal,appkit-modal{backdrop-filter:none !important;-webkit-backdrop-filter:none !important}`;
document.head.appendChild(brand);

// the mark (two half-discs = the two legs, the magenta sliver between them) and the lowercase wordmark, so the window carries our logo
const LOGO = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="132" height="32" viewBox="0 0 132 32"><path fill="#F2EEE6" d="M14 4a12 12 0 0 0 0 24z"/><rect fill="#F04FD0" x="15" y="8" width="2" height="16"/><path fill="#F2EEE6" d="M18 8a12 12 0 0 1 0 24z"/><text x="42" y="24" font-family="Source Serif 4,Georgia,serif" font-size="24" letter-spacing="-0.3"><tspan fill="#A9A59D">hy</tspan><tspan fill="#F2EEE6">duo</tspan></text></svg>');

const el = document.createElement('div');
el.id = 'privy-root';
document.body.appendChild(el);
const T = window.PRIVY_TEXT || {};
createRoot(el).render(
  <PrivyProvider appId={window.PRIVY_APP_ID} config={{
    loginMethods: ['wallet'],
    appearance: { theme: '#111114', accentColor: '#F2EEE6', logo: LOGO, landingHeader: T.header, loginMessage: T.message,
      walletChainType: 'ethereum-only', showWalletLoginFirst: true, walletList: ['detected_ethereum_wallets', 'metamask', 'rabby_wallet', 'coinbase_wallet', 'wallet_connect_qr'] },
    embeddedWallets: { ethereum: { createOnLogin: 'off' }, showWalletUIs: false },
  }}><Bridge /></PrivyProvider>
);
