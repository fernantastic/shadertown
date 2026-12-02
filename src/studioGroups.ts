export type StudioGroup = {
  id: string;
  title: string;
  builtIn: boolean;
  sketches: string[];
};

export const studioBuiltInGroups = [
  { id: "showcase", title: "Showcase" },
  { id: "teachers", title: "Teacher’s Shaders" },
] as const;
