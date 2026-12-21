# Notification language

The bell and toasts call `resolveNotification` with the current display language. Client notices
that can arrive before saved preferences load store a code and language-neutral metadata, so
changing language or reloading the page also changes their wording.

- Initial loading uses `loading.startup.running` with the partial-load reason, project progress
  and deferred-repository count. History import uses `loading.journal.running` with its state,
  harness and numeric progress. Their details reuse the existing startup and journal text helpers.
- Completion uses `loading.startup.done` or `loading.journal.done`. Running and completion keep
  the same `meta.notificationKey`; every new load explicitly replaces the completion code rather
  than depending on the HTTP handler clearing an omitted code. The App effect still resends on a
  language change, although existing notices now translate without another POST.
- Restored voice drafts use `voice.recovered` with raw `durationMs` and the existing session
  action metadata. The resolver formats the duration and translates the notice when it is read.
- `hardware.pressure` stores resource readings in `meta.pressures`. The client computes these
  readings from the hardware snapshot; `pressureRecommendation` supplies their wording only at
  display time. The crossing into critical remains the only trigger. Older notices containing
  only `meta.detail` retain that sentence as a compatibility fallback; they cannot be translated
  without the original readings.

`NOTIFICATION_TEXT` supplies PT/EN titles and messages, including fallback progress copy. Dynamic
details are composed by the resolver. Existing notices with only raw title/message remain readable.
