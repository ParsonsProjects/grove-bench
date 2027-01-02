const API_KEY = import.meta.env.VITE_POSTHOG_API_KEY;
const HOST = import.meta.env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com';
const CONSENT_KEY = 'grove_analytics_consent';

const CONFIG = {
  api_host: HOST,
  autocapture: false,
  capture_pageview: true,
  persistence: 'localStorage',
  // Skips the high-entropy client hint for the phone's hardware model.
  disableDeviceModel: true,
  // Declining deletes what PostHog stored, not just stops the sending.
  opt_out_persistence_by_default: true,
  // The page uses no feature flags, and reset() would ask PostHog for the new
  // ID's flags just as the visitor declines.
  advanced_disable_feature_flags: true,
  // The banner doesn't ask for these, so no setting in PostHog may turn them on.
  disable_session_recording: true,
  capture_heatmaps: false,
  capture_dead_clicks: false,
  capture_performance: false,
  capture_exceptions: false,
  disable_surveys: true,
  disable_product_tours: true,
  disable_conversations: true,
  disable_external_dependency_loading: true,
};

/**
 * Resolves to the initialized posthog-js client, or null if it failed to
 * load. Unset until the visitor accepts, so nobody downloads it before then.
 * @type {Promise<import('posthog-js').PostHog | null> | undefined}
 */
let loading;

function load() {
  loading ??= import('posthog-js')
    .then(({ default: posthog }) => {
      // Declined again while it was loading: init would send a pageview.
      if (localStorage.getItem(CONSENT_KEY) !== 'accepted') {
        loading = undefined;
        return null;
      }
      posthog.init(API_KEY, CONFIG);
      return posthog;
    })
    .catch(() => null);
  return loading;
}

/**
 * Initialize landing page analytics.
 * Returns the current consent state: 'accepted', 'declined', or 'pending'.
 */
export function initLandingAnalytics() {
  const consent = localStorage.getItem(CONSENT_KEY);

  if (API_KEY && consent === 'accepted') load();

  return consent || 'pending';
}

export function acceptAnalytics() {
  localStorage.setItem(CONSENT_KEY, 'accepted');
  if (!API_KEY) return;

  // Opting in also captures the initial pageview, since capture_pageview is on.
  load().then((posthog) => posthog?.opt_in_capturing());
}

/** Also for someone who accepted earlier (analytics choices in the footer). */
export function declineAnalytics() {
  localStorage.setItem(CONSENT_KEY, 'declined');
  if (!API_KEY) return;
  if (!loading) return forget();
  loading.then((posthog) => {
    // Accepted again meanwhile.
    if (localStorage.getItem(CONSENT_KEY) !== 'declined') return;
    // reset() goes first: it also clears the stored opt-out.
    posthog?.reset(true);
    posthog?.opt_out_capturing();
    forget();
  });
}

/** Delete what PostHog stored here, also when it failed to load this time.
 *  Only this page's: other sites may share the address. */
function forget() {
  for (const storage of [localStorage, sessionStorage]) {
    for (const key of Object.keys(storage)) {
      if (key.startsWith(`ph_${API_KEY}`)) storage.removeItem(key);
    }
  }
}

export function trackLandingEvent(event, properties) {
  loading?.then((posthog) => posthog?.capture(event, properties));
}
