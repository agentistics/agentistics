# Default model for new sessions

The new-session modal lets the person mark a model with ★ for each assistant. The button beside
the model picker toggles the current model; each model row can also set or clear its star. Marking
another model replaces that assistant's previous choice. No assistant configuration file is changed.

The choice lives in the existing user UI preferences, under `ui.newSessionDefaultModels` on a local
machine, as a map of assistant ids to model ids. Malformed entries are ignored when read. A saved
model is used only while that assistant still offers it. On opening the ordinary wizard, the star
takes precedence over the last session's model, followed by the assistant's own default. Explicit
preset models and restored in-progress wizard answers retain their choices.

The same picker works for every assistant with a model catalog, including the native assistant's
current provider. A missing model falls back without removing the saved preference, so it can be
used again if the assistant offers it later. Unsupported or arbitrary typed model ids cannot be
starred. `agentistics_get_preferences` exposes `newSessionDefaultModels` as a read-only field;
the preferences setter does not change it.
