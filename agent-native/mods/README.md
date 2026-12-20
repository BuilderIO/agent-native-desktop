# Mods moved to Agent Native

Edit [mods](https://github.com/BuilderIO/agent-native/tree/main/mods), the [CLI and apply code](https://github.com/BuilderIO/agent-native/tree/main/packages/mods) and [an-mod skill](https://github.com/BuilderIO/agent-native/tree/main/skills/an-mod) in the public repository.

After the public change lands, put its full commit in `agent-native/mods/revision` and run `node agent-native/sync-mods.ts`. Desktop imports that snapshot from `agent-native/upstream`. The install step restores it automatically. Test the Store and packaged build with the new pin. Keep host UI and Electron integration here.
