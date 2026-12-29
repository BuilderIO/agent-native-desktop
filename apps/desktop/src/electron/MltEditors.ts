// Editors whose mods are scripts they never load: they work on a copy of the last saved project.
export const isMltEditor = (id: string) => id === "kdenlive" || id === "shotcut";
