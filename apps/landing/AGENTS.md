# Repository guidelines

## Project structure & module organization
The public site is a small static Astro site with no UI framework. Pages live in `pilot/src/pages/`, the layout in `pilot/src/layouts/`, components in `pilot/src/components/`, and browser scripts in `pilot/src/scripts/`. Only `pilot-public/` is copied as is. `scripts/verify-pilot-static.mjs` lists every file that may be published.

## Build, test, and development commands
Use the workspace `pnpm` lockfile from the repository root.

- `pnpm dev:landing` starts the Astro dev server from the repository root.
- `pnpm landing:build` creates the production build in `apps/landing/dist/`.
- `pnpm landing:preview` serves the built site locally for a final check.
- `pnpm --filter @lobbystack/landing lint` runs ESLint on TypeScript and TSX files.
- `pnpm landing:typecheck` runs `astro check` with the strict TypeScript config.
- `pnpm --filter @lobbystack/landing format` formats `*.ts`, `*.tsx`, and `*.astro` files with Prettier.

## Coding style & naming conventions
TypeScript with strict checking and Astro components with scoped styles. Prefer PascalCase for components, camelCase for utilities, and lowercase route filenames. Site-wide rules live in `pilot/src/styles/global.css`.

## Testing guidelines
Run `pnpm landing:build`, `pnpm landing:typecheck`, `pnpm --filter @lobbystack/landing lint`, `test` and `pilot:test`. For visible changes, check the affected page in `pnpm dev:landing`.

## Commit & pull request guidelines
Use conventional commit messages, for example `feat: refine landing hero`.

## Design conventions
Follow `DESIGN.md`. Use real product screenshots only, never generated ones.

## Configuration notes
Do not commit secrets. Project configuration lives in `astro.config.mjs`, `tsconfig.json` and `eslint.config.js`; update these intentionally and mention config changes in your PR.
