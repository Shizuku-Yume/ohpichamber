import * as React from 'react';

export function useCustomServerAddress(serverUrl: string) {
  const [committedUrl, commitUrl] = React.useState(serverUrl);
  const previousUrl = React.useRef(serverUrl);
  React.useEffect(() => {
    const wasSettled = previousUrl.current.trim() === committedUrl.trim();
    previousUrl.current = serverUrl;
    if (wasSettled) commitUrl(serverUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- committedUrl is the settle reference, not a trigger
  }, [serverUrl]);

  return { committedUrl, commitUrl };
}
