# The trip model

`trip.ts` and `geo.ts` were imported from Orbit's admin portal
(`admin/src/modules/simulator`) through an `@orbit-trip` alias until Fluxon left the
Orbit repository (2026-11-24). They are copies now, taken from Orbit `main` at
`12b120c2`. Both are pure: no React, no map, no network.

The Location tab plays these trips into an emulator or simulator, and Orbit's portal
moves its simulated members with the same model. If the portal's speeds, settling or
arrival rules change, bring the change across by hand.
