// Session-storage flag marking that the time-based landing decision
// (Themes during US market hours, Overview otherwise) has already been
// made for this app session. Shared by the root LandingRedirect, the
// PwaLandingBounce effect, and the pre-paint PwaLandingBounceScript so
// all three agree on the key.
export const LANDING_SESSION_KEY = 'tj-landing-decided'
