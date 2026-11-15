// The Agent-Native app icon, whatever this build's channel.
import appIconUrl from "../../../../agent-native/brand/assets/web/apple-touch-icon.png";

export function T3AppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}
