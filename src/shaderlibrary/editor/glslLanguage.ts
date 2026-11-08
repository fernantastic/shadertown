/**
 * GLSL ES syntax highlighting for Monaco.
 *
 * Monaco ships no GLSL support, so this is a Monarch tokenizer — the same
 * mechanism Monaco's own built-in languages use. It is highlighting only: no
 * parsing, no scope analysis. The number scrubber does its own literal
 * detection rather than relying on these tokens, so it stays correct even
 * where the tokenizer is approximate.
 */

import type * as Monaco from "monaco-editor";
import { foldingBlocks } from "./foldingBlocks";

export const GLSL_LANGUAGE_ID = "glsl";

export const KEYWORDS = [
  "attribute", "const", "uniform", "varying", "buffer", "shared", "coherent",
  "volatile", "restrict", "readonly", "writeonly", "layout", "centroid", "flat",
  "smooth", "noperspective", "patch", "sample", "break", "continue", "do", "for",
  "while", "switch", "case", "default", "if", "else", "subroutine", "in", "out",
  "inout", "invariant", "precise", "discard", "return", "struct", "precision",
  "highp", "mediump", "lowp",
];

export const TYPES = [
  "void", "bool", "int", "uint", "float", "double",
  "vec2", "vec3", "vec4", "bvec2", "bvec3", "bvec4",
  "ivec2", "ivec3", "ivec4", "uvec2", "uvec3", "uvec4",
  "dvec2", "dvec3", "dvec4",
  "mat2", "mat3", "mat4",
  "mat2x2", "mat2x3", "mat2x4",
  "mat3x2", "mat3x3", "mat3x4",
  "mat4x2", "mat4x3", "mat4x4",
  "sampler2D", "sampler3D", "samplerCube", "sampler2DArray", "sampler2DShadow",
  "samplerCubeShadow", "isampler2D", "usampler2D", "isampler3D", "usampler3D",
];

const BUILTIN_FUNCTIONS = [
  "radians", "degrees", "sin", "cos", "tan", "asin", "acos", "atan", "sinh",
  "cosh", "tanh", "asinh", "acosh", "atanh", "pow", "exp", "log", "exp2",
  "log2", "sqrt", "inversesqrt", "abs", "sign", "floor", "trunc", "round",
  "roundEven", "ceil", "fract", "mod", "modf", "min", "max", "clamp", "mix",
  "step", "smoothstep", "isnan", "isinf", "length", "distance", "dot", "cross",
  "normalize", "faceforward", "reflect", "refract", "matrixCompMult", "outerProduct",
  "transpose", "determinant", "inverse", "lessThan", "lessThanEqual",
  "greaterThan", "greaterThanEqual", "equal", "notEqual", "any", "all", "not",
  "texture", "textureProj", "textureLod", "textureOffset", "texelFetch",
  "textureGrad", "textureSize", "texture2D", "textureCube", "dFdx", "dFdy",
  "fwidth", "gl_FragCoord", "gl_FragColor", "gl_Position", "gl_PointSize",
  "gl_PointCoord", "gl_FrontFacing", "gl_VertexID", "gl_InstanceID",
];

/** Register GLSL once per Monaco instance. Safe to call repeatedly. */
export function registerGlsl(monaco: typeof Monaco): void {
  if (monaco.languages.getLanguages().some((l) => l.id === GLSL_LANGUAGE_ID)) {
    return;
  }

  monaco.languages.register({
    id: GLSL_LANGUAGE_ID,
    extensions: [".frag", ".vert", ".glsl"],
    aliases: ["GLSL", "glsl"],
  });

  monaco.languages.registerFoldingRangeProvider(GLSL_LANGUAGE_ID, {
    provideFoldingRanges: model => foldingBlocks(model.getValue()).filter(block => block.startLine < block.endLine).map(block => ({ start: block.startLine, end: block.endLine })),
  });

  monaco.languages.setLanguageConfiguration(GLSL_LANGUAGE_ID, {
    comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    brackets: [
      ["{", "}"],
      ["[", "]"],
      ["(", ")"],
    ],
    autoClosingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: '"', close: '"' },
    ],
    surroundingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
    ],
  });

  monaco.languages.setMonarchTokensProvider(GLSL_LANGUAGE_ID, {
    defaultToken: "",
    keywords: KEYWORDS,
    types: TYPES,
    builtins: BUILTIN_FUNCTIONS,
    operators: [
      "=", ">", "<", "!", "~", "?", ":", "==", "<=", ">=", "!=", "&&", "||",
      "++", "--", "+", "-", "*", "/", "&", "|", "^", "%", "<<", ">>", "+=",
      "-=", "*=", "/=", "&=", "|=", "^=", "%=", "<<=", ">>=",
    ],
    symbols: /[=><!~?:&|+\-*/^%]+/,

    tokenizer: {
      root: [
        // Preprocessor, including the #include this library resolves itself.
        [/^\s*#\s*\w+/, "keyword.directive"],

        [
          /[a-zA-Z_]\w*/,
          {
            cases: {
              "@types": "type",
              "@keywords": "keyword",
              "@builtins": "predefined",
              "@default": "identifier",
            },
          },
        ],

        { include: "@whitespace" },

        [/[{}()[\]]/, "@brackets"],
        [
          /@symbols/,
          { cases: { "@operators": "operator", "@default": "" } },
        ],

        // Numbers. Ordering matters: float forms before the integer form, or
        // "1.5" tokenizes as "1" then ".5".
        [/\d*\.\d+([eE][-+]?\d+)?[fF]?/, "number.float"],
        [/\d+\.\d*([eE][-+]?\d+)?[fF]?/, "number.float"],
        [/\d+[eE][-+]?\d+[fF]?/, "number.float"],
        [/0[xX][0-9a-fA-F]+[uU]?/, "number.hex"],
        [/\d+[fF]/, "number.float"],
        [/\d+[uU]?/, "number"],

        [/[;,.]/, "delimiter"],
      ],

      whitespace: [
        [/[ \t\r\n]+/, ""],
        [/\/\*/, "comment", "@comment"],
        [/\/\/.*$/, "comment"],
      ],

      comment: [
        [/[^/*]+/, "comment"],
        [/\*\//, "comment", "@pop"],
        [/[/*]/, "comment"],
      ],
    },
  } as Monaco.languages.IMonarchLanguage);
}
