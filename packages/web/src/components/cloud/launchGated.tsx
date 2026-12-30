/**
 * The Cloud's app-level entries behind the launch flag (`lib/cloudLaunch.ts`): until the Cloud
 * launches, the chip, the banners, the dialog host and the aside block render nothing at all, so a
 * person never meets a "Sign in to the Cloud" prompt. App.tsx imports these, never the raw parts.
 */
import { cloudLaunched } from '../../lib/cloudLaunch'
import { CloudAsideBlock as AsideBlock, CloudChip as Chip } from './CloudChrome'
import { CloudBanners as Banners } from './CloudBanners'
import { CloudHost as Host } from './CloudDialogs'
import { AsideSlots } from '../cloudRunner/AsideSlots'

type Lang = { lang: 'pt' | 'en' }

export const CloudChip = (p: Lang) => (cloudLaunched() ? <Chip {...p} /> : null)
export const CloudBanners = (p: Lang) => (cloudLaunched() ? <Banners {...p} /> : null)
export const CloudHost = (p: Lang) => (cloudLaunched() ? <Host {...p} /> : null)
export const CloudAsideBlock = (p: Lang & { collapsed?: boolean }) => (cloudLaunched()
  ? <>{!p.collapsed && <AsideSlots lang={p.lang} />}<AsideBlock {...p} /></>
  : null)
