/** Visual fixture server: agentop run mounts dependency directories read-only. */
import config from './vite.config'
export default { ...config, cacheDir: `${process.env.HOME}/run-on-vite-cache` }
