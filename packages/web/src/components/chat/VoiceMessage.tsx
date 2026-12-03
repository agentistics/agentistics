/** Voice UI compatibility exports and bindings to the page's device/storage controller. */
import { voiceController } from '../../lib/voiceController'
import { VoiceStrip as VoiceStripView, VoiceRowMark as VoiceRowMarkView } from './VoiceStrip'
import type { ComponentProps } from 'react'
export { ComposerTip, LiveWave, VoiceMessageBody, voiceBubbleWidth, noTranscriptSentence } from './VoicePresentation'

export function VoiceStrip(props: Omit<ComponentProps<typeof VoiceStripView>, 'controller'> & { controller?: ComponentProps<typeof VoiceStripView>['controller'] }) {
  return <VoiceStripView {...props} controller={props.controller ?? voiceController()} />
}

export function VoiceRowMark(props: Omit<ComponentProps<typeof VoiceRowMarkView>, 'controller'> & { controller?: ComponentProps<typeof VoiceRowMarkView>['controller'] }) {
  return <VoiceRowMarkView {...props} controller={props.controller ?? voiceController()} />
}
