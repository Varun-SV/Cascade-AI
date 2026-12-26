/** Files that a project's programs, tests and tools go by without being run themselves: `package.json` says what `npm test` does. */
const SETTINGS = /(?:^|\/)(?:[^/]*\.(?:json|jsonc|toml|ya?ml|ini|cfg|conf|properties|xml|gradle|mod|sum|mk)|(?:GNU)?[Mm]akefile|[Jj]ustfile|Dockerfile[^/]*|Procfile|Gemfile|Rakefile|Pipfile|requirements[^/]*\.txt|constraints[^/]*\.txt|CMakeLists\.txt|(?:poetry|Cargo|composer|Gemfile|yarn|uv|Pipfile|pnpm-lock)\.lock|\.env[^/]*|\.[\w-]+rc(?:\.\w+)?|\.(?:nvmrc|node-version|python-version|ruby-version|tool-versions|rspec|babelrc))$/;
/** Not the project's own: what is installed, kept by a tool, or Cascade's. */
const NOT_ITS_OWN = /(?:^|\/)(?:\.cascade|\.git|node_modules|__pycache__|\.pytest_cache|\.venv|venv|coverage)\//;

export const isSetting = (file: string): boolean => SETTINGS.test(file) && !NOT_ITS_OWN.test(file);
