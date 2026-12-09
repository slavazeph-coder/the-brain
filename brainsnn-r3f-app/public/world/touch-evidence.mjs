import * as api from './touch-core.mjs';
import {sha256} from './projects-sha256.mjs';
import {factory} from './touch-review-tools.mjs';
const hash=s=>Array.from(sha256(new TextEncoder().encode(s)),b=>b.toString(16).padStart(2,'0')).join('');
export const {health,tracks,makeBundle,verifyBundle,benchmark}=factory(api,hash);
