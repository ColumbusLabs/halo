import {
  getGT,
  getMessages,
  msg,
  plural,
  part,
  setLocale,
  T,
  useGT,
  useMessages,
  Var,
} from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { haloAppText } from "./haloProductName.halo";
import { I18nProvider } from "./I18nProvider";
import { startI18n, whenLocaleReady } from "./runtime";

// Messages upstream wrote, so their translations are the ones the app ships.
const NO_COMMAND = msg("This version of T3 Code has no command with this name.");

function Copy() {
  const gt = useGT();
  const resolve = useMessages();
  const count = 2;
  return (
    <>
      <p data-testid="jsx">
        <T>Keep T3 Code open while the relay client is installed.</T>
      </p>
      <p data-testid="hook">{gt`T3 Code home`}</p>
      <p data-testid="table">{resolve(NO_COMMAND)}</p>
      <p data-testid="plural">
        {gt`${plural(
          { count },
          {
            one: part`T3 Code removed ${{ count }} hidden character. Read the prompt before you send it.`,
            other: part`T3 Code removed ${{ count }} hidden characters. Read the prompt before you send it.`,
          },
        )}`}
      </p>
      <p data-testid="service">
        <T>
          No device has connected through <Var>{"T3"}</Var> Connect yet.
        </T>
      </p>
    </>
  );
}

// The app's own boot path, as appInit runs it.
startI18n();
await whenLocaleReady();

it.each([
  {
    locale: "en",
    expected: {
      jsx: "Keep Halo open while the relay client is installed.",
      hook: "Halo home",
      table: "This version of Halo has no command with this name.",
      plural: "Halo removed 2 hidden characters. Read the prompt before you send it.",
      service: "T3 Connect",
    },
  },
  {
    locale: "de",
    expected: {
      jsx: "Halo",
      hook: "Halo",
      table: "Halo",
      plural: "Halo",
      service: "T3 Connect",
    },
  },
])("names the product Halo in $locale", async ({ locale, expected }) => {
  await using _screen = await render(<Copy />, { locale });

  for (const [testId, text] of Object.entries(expected)) {
    await expect.poll(() => page.getByTestId(testId).element().textContent).toContain(text);
    expect(page.getByTestId(testId).element().textContent).not.toContain("T3 Code");
  }
});

it("covers messages resolved outside React under the app's provider", async () => {
  await using _screen = await render(
    <I18nProvider>
      <Copy />
    </I18nProvider>,
    { locale: false },
  );

  // The previous case leaves GT on German.
  await setLocale("en");
  const m = await getMessages();
  await vi.waitFor(() =>
    expect(m(NO_COMMAND)).toBe("This version of Halo has no command with this name."),
  );
  const t = await getGT();
  expect(t`T3 Code home`).toBe("Halo home");
  expect(haloAppText("T3 Code Desktop")).toBe("Halo Desktop");
});
