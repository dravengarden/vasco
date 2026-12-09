# App

### req-p4q5r6: Greeting boundary

The app composes a greeting using a supplied name normalization function; it
does not require access to another repository at runtime. The normalization
interface is defined by the core project's ADR.

- Verified-by: `test:tests/app.test.ts::uses the supplied normalizer`
