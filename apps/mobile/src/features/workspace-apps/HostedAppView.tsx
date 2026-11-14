import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import { WebView } from "react-native-webview";

import { AppText as Text } from "../../components/ui/AppText";
import { readToken } from "../agent-native-chat/session";
import { WORKSPACE_APP_GUEST_SCRIPT } from "./guestScript";
import { isGoogleAuthStart, isGoogleConsent, signInWithGoogle } from "./googleSignIn";
import { isSessionPromoteUrl, sessionPromoteUrl } from "./oauthCallback";

const LOAD_FAILED = "That page could not load. Check the connection and try again.";
const SIGN_IN_NOT_FINISHED = "Google sign-in did not finish. Try again.";

/**
 * A hosted Agent-Native web app shown full size, with Google sign-in handed to the system browser
 * (Google refuses embedded pages) and the session carried back into the page.
 */
export function HostedAppView(props: { readonly baseUrl: string; readonly name: string }) {
  const { baseUrl } = props;
  const origin = baseUrl.replace(/^(https?:\/\/[^/]+).*$/i, "$1");
  const [source, setSource] = useState<{ uri: string | null; key: number }>({ uri: null, key: 0 });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the chat session from the device keychain, outside React
  useEffect(() => {
    // Signed in to chat already: try that session on this app first. An app that does not accept
    // it falls through to its own sign-in page.
    void readToken().then((token) =>
      setSource((current) => ({
        uri: token ? sessionPromoteUrl(baseUrl, token) : baseUrl,
        key: current.key,
      })),
    );
  }, [baseUrl]);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const signingIn = useRef(false);

  const reload = (uri: string = baseUrl) => {
    setNotice(null);
    setLoaded(false);
    setSource((current) => ({ uri, key: current.key + 1 }));
  };
  const startSignIn = (startUrl: string) => {
    if (signingIn.current) return;
    signingIn.current = true;
    setNotice(null);
    signInWithGoogle(startUrl)
      .then((token) => {
        if (token === null) setNotice(SIGN_IN_NOT_FINISHED);
        else reload(sessionPromoteUrl(baseUrl, token));
      })
      .catch(() => setNotice(SIGN_IN_NOT_FINISHED))
      .finally(() => {
        signingIn.current = false;
      });
  };

  return (
    <View className="flex-1 bg-screen">
      {source.uri === null ? null : (
        <WebView<object>
          key={source.key}
          source={{ uri: source.uri }}
          injectedJavaScriptBeforeContentLoaded={WORKSPACE_APP_GUEST_SCRIPT}
          onLoadEnd={() => {
            // The session endpoint has set the cookie: forget the token and open the app itself.
            if (source.uri !== null && isSessionPromoteUrl(source.uri)) {
              reload();
              return;
            }
            setLoaded(true);
          }}
          onContentProcessDidTerminate={() => reload(source.uri ?? baseUrl)}
          onError={() => setNotice(LOAD_FAILED)}
          onHttpError={() => setNotice(LOAD_FAILED)}
          onShouldStartLoadWithRequest={(request) => {
            if (isGoogleAuthStart(request.url, origin) || isGoogleConsent(request.url)) {
              startSignIn(request.url);
              return false;
            }
            // Frames inside the page (embeds, trackers) load in place; only a page change leaves.
            if (request.isTopFrame === false) return true;
            if (request.url === "about:blank" || request.url.startsWith(origin)) return true;
            void Linking.openURL(request.url);
            return false;
          }}
          originWhitelist={["https://*", "http://*"]}
          setSupportMultipleWindows={false}
          sharedCookiesEnabled
          style={{ flex: 1, backgroundColor: "transparent" }}
        />
      )}
      {!loaded && notice === null ? (
        <View
          pointerEvents="none"
          className="absolute inset-0 items-center justify-center bg-screen"
        >
          <Text className="text-xs text-foreground-muted">Loading {props.name}…</Text>
        </View>
      ) : null}
      {notice !== null ? (
        <View className="absolute inset-x-0 bottom-24 mx-4 gap-2 rounded-2xl border border-border bg-sheet-solid p-3">
          <Text className="text-xs text-foreground">{notice}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => reload()}
            className="h-9 items-center justify-center self-start rounded-full bg-subtle px-4"
          >
            <Text className="text-xs font-t3-bold text-foreground">Try again</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
