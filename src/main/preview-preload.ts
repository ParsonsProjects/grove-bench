/**
 * Runs in your Preview page and every frame in it before the page's own
 * scripts. It only puts quietWhileHidden in the page: nothing of Grove's is
 * exposed to it, and it must stay that way, as any site can open there.
 */
import { contextBridge } from 'electron';
import { quietWhileHidden } from './preview-scripts.js';

contextBridge.executeInMainWorld({ func: quietWhileHidden });
