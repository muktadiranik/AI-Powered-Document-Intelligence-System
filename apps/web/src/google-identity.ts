export interface GoogleIdentity {
  initialize(options: {
    client_id: string;
    nonce: string;
    auto_select: false;
    use_fedcm_for_button: true;
    callback: (response: { credential: string }) => void;
  }): void;
  renderButton(
    element: HTMLElement,
    options: { theme: 'outline'; size: 'large'; text: 'signin_with'; width: number },
  ): void;
  disableAutoSelect(): void;
}
declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdentity } };
  }
}
let loading: Promise<GoogleIdentity> | undefined;
export function disableGoogleAutoSelect() {
  window.google?.accounts.id.disableAutoSelect();
}
export function loadGoogleIdentity() {
  if (window.google?.accounts.id) return Promise.resolve(window.google.accounts.id);
  loading ??= new Promise<GoogleIdentity>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.referrerPolicy = 'origin';
    const timeout = setTimeout(() => fail(), 10000);
    const fail = () => {
      clearTimeout(timeout);
      script.remove();
      loading = undefined;
      reject(
        new Error(
          'Google sign-in could not load. Check your connection or browser blocking settings and retry.',
        ),
      );
    };
    script.onerror = fail;
    script.onload = () => {
      clearTimeout(timeout);
      if (window.google?.accounts.id) resolve(window.google.accounts.id);
      else fail();
    };
    document.head.append(script);
  });
  return loading;
}
