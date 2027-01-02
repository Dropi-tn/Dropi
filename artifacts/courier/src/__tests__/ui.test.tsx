import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { colors, TOUCH, TOUCH_LARGE } from "../theme";
import { Banner, Button, Card, EmptyState, StatusPill, statusTone } from "../ui";

type Style = Parameters<typeof StyleSheet.flatten>[0];
const flat = (node: { props: { style?: unknown } }) => {
  const style = node.props.style as Style | ((s: { pressed: boolean }) => Style);
  return StyleSheet.flatten(typeof style === "function" ? style({ pressed: false }) : style) as Record<string, unknown>;
};

describe("Button", () => {
  it("is a button of at least 48 dp, 60 dp when large, with the variant's colours", async () => {
    await render(
      <>
        <Button label="Go" onPress={jest.fn()} />
        <Button label="Big" size="large" variant="danger" onPress={jest.fn()} />
      </>,
    );
    const go = flat(screen.getByRole("button", { name: "Go" }));
    expect(go.minHeight).toBe(TOUCH);
    expect(go.backgroundColor).toBe(colors.green);
    const big = flat(screen.getByRole("button", { name: "Big" }));
    expect(big.minHeight).toBe(TOUCH_LARGE);
    expect(big.borderColor).toBe(colors.coral);
  });

  it("does nothing while disabled or busy, and says so to TalkBack", async () => {
    const onPress = jest.fn();
    await render(
      <>
        <Button label="Off" disabled onPress={onPress} />
        <Button label="Busy" busy onPress={onPress} />
      </>,
    );
    expect(screen.getByRole("button", { name: "Off" })).toBeDisabled();
    await fireEvent.press(screen.getByRole("button", { name: "Off" }));
    expect(onPress).not.toHaveBeenCalled();
    expect(screen.queryByText("Busy")).toBeNull(); // a spinner instead of the label
  });
});

describe("Card", () => {
  it("is a plain box without onPress, a labelled button with it", async () => {
    const onPress = jest.fn();
    await render(
      <>
        <Card>
          <StatusPill label="Plain" />
        </Card>
        <Card onPress={onPress} accessibilityLabel="DRP-1, Assigned">
          <StatusPill label="Tap" />
        </Card>
      </>,
    );
    expect(screen.getAllByRole("button")).toHaveLength(1);
    await fireEvent.press(screen.getByRole("button", { name: "DRP-1, Assigned" }));
    expect(onPress).toHaveBeenCalled();
  });
});

describe("StatusPill and statusTone", () => {
  it.each([
    ["assigned", "neutral"],
    ["picked_up", "active"],
    ["in_transit", "active"],
    ["failed_attempt", "warning"],
    ["delivered", "done"],
    ["returned", "off"],
    ["cancelled", "off"],
  ] as const)("%s → %s", (status, tone) => expect(statusTone(status)).toBe(tone));

  it("always shows its text (never colour alone)", async () => {
    await render(<StatusPill label="Delivery failed" tone="warning" />);
    expect(screen.getByText("Delivery failed")).toBeTruthy();
  });
});

describe("EmptyState and Banner", () => {
  it("gives a title, a reason and an action", async () => {
    const onPress = jest.fn();
    await render(<EmptyState title="No jobs yet" body="Stay on shift." action={<Button label="Refresh" onPress={onPress} />} />);
    expect(screen.getByRole("header", { name: "No jobs yet" })).toBeTruthy();
    expect(screen.getByText("Stay on shift.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
    expect(onPress).toHaveBeenCalled();
  });

  it("announces only alert banners", async () => {
    await render(
      <>
        <Banner>
          <StatusPill label="Quiet" />
        </Banner>
        <Banner tone="warning" alert>
          <StatusPill label="Loud" />
        </Banner>
      </>,
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });
});
