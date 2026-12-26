// Register domain-event listeners exactly once for the test process. The
// periodic timers are NOT started; tests drive the worker with explicit ticks.
import { registerDispatchListeners } from '../src/services/dispatch';
import { startTracker } from '../src/realtime/tracker';

registerDispatchListeners();
startTracker();
