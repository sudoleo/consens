/**
 * Folders a game engine or a toolchain fills by itself beside what the person
 * made. A Unity project of a hundred files has a hundred thousand in `Library`.
 * Their names alone may be anybody's (`Library`, `Logs`, `build`), so each
 * counts only where the project it belongs to lies next to it.
 *
 * `again`: the program makes all of it anew. `beside`: it also holds what
 * cannot be made again, such as a finished build, a plugin's libraries or saved
 * games, so nothing is decided without looking at it. `slow`: a game engine,
 * which can take hours to make its folders anew.
 */
const PROJECTS = [
  { slow: true, beside: (names) => names.has("Assets") && names.has("ProjectSettings"), again: ["Library", "Temp", "Obj", "obj", "Logs", "MemoryCaptures"], kept: ["UserSettings", "Build", "Builds"] },
  { slow: true, file: /\.uproject$/i, again: ["Intermediate", "DerivedDataCache"], kept: ["Binaries", "Saved"] },
  { slow: true, file: /\.uplugin$/i, again: ["Intermediate"], kept: ["Binaries"] },
  { slow: true, file: /^project\.godot$/, again: [".godot", ".import"] },
  { file: /\.(?:xcodeproj|xcworkspace)$|^Package\.swift$/, again: [".build", "DerivedData"], kept: ["build"] },
  { file: /^(?:build|settings)\.gradle(?:\.kts)?$/, again: [".gradle", ".kotlin", ".cxx", ".externalNativeBuild"], kept: ["build"] },
  { file: /^pubspec\.yaml$/, again: [".dart_tool"], kept: ["build"] },
  { file: /\.(?:cs|fs|vb)proj$/i, again: ["obj"], kept: ["bin"] },
  { file: /^Cargo\.toml$/, again: ["target"] },
  { beside: (names) => names.has("package.json") && names.has("app.json"), again: [".expo"] },
];

/** `names`: everything that lies in one folder. Returns the names of those in it that are made there. */
export function made(names) {
  const all = new Set(names);
  const again = new Set();
  const kept = new Set();
  const slow = new Set();
  for (const project of PROJECTS) {
    if (!(project.beside ? project.beside(all) : [...all].some((name) => project.file.test(name)))) continue;
    for (const name of project.again) again.add(name);
    for (const name of project.kept || []) kept.add(name);
    if (project.slow) for (const name of [...project.again, ...(project.kept || [])]) slow.add(name);
  }
  return { again, slow, any: (name) => again.has(name) || kept.has(name) };
}
