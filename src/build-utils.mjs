import path from 'node:path';

export const pruneZodLocales = {
  name: 'prune-zod-locales',
  setup(build) {
    build.onLoad({ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/][^\\/]+\.js$/ }, (args) => {
      const base = path.basename(args.path);
      if (base === 'index.js' || base === 'en.js') return null;
      return {
        contents: 'export default function() { return { localeError: () => "Invalid input" }; }',
        loader: 'js',
      };
    });
  },
};
