/**
 * Side effect only. It must be the FIRST import of an entry module: imports are evaluated in order,
 * so this runs before anything that reads the configuration or a feature flag is loaded.
 */
import { enforceRuntimeAtBoot } from './runtime-boot'

enforceRuntimeAtBoot()
