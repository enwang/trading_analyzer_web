import { LANDING_SESSION_KEY } from '@/lib/landing-session'

// Blocking, pre-paint version of the PwaLandingBounce decision. The React
// effect in PwaLandingBounce runs only after the Overview page has painted,
// so a standalone cold open visibly flashed Overview before replacing to
// /themes. This inline script sits at the top of the Overview page HTML and
// runs during parsing — before the page content below it is parsed or
// painted — and performs the identical check (standalone display mode,
// once per app session, US regular market hours per lib/market-hours.ts)
// with a hard location.replace. PwaLandingBounce stays mounted as a
// fallback for the case where this script does not run.
const BOUNCE_SCRIPT = `(function(){try{
var s=window.matchMedia('(display-mode: standalone)').matches||window.navigator.standalone===true;
if(!s)return;
if(window.sessionStorage.getItem('${LANDING_SESSION_KEY}'))return;
window.sessionStorage.setItem('${LANDING_SESSION_KEY}','1');
var p=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
var v=function(t){for(var i=0;i<p.length;i++){if(p[i].type===t)return p[i].value}return ''};
var wd=v('weekday');
if(wd==='Sat'||wd==='Sun')return;
var m=Number(v('hour'))*60+Number(v('minute'));
if(m>=570&&m<960)window.location.replace('/themes');
}catch(e){}})();`

export function PwaLandingBounceScript() {
  return <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: BOUNCE_SCRIPT }} />
}
