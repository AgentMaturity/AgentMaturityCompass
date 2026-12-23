#import <Cocoa/Cocoa.h>

static NSSize AMCFirstSize(NSSize visible) {
  return NSMakeSize(MIN(1280, visible.width), MIN(820, visible.height));
}

static BOOL AMCBrowserLink(NSURL *url) {
  return [@[@"http", @"https", @"mailto"] containsObject:url.scheme.lowercaseString ?: @""]
      && !url.user && !url.password && ![url.fragment hasPrefix:@"owner="] && ![url.fragment hasPrefix:@"start="];
}

// The private pipe may name the chat once. Never persist a fragment as Studio's base URL.
static NSURL *AMCStartBase(NSString *text) {
  if (!text || ![[NSPredicate predicateWithFormat:@"SELF MATCHES %@",
      @"http://127[.]0[.]0[.]1:[0-9]{1,5}/console/chat#start=[A-Za-z0-9_-]{32}"] evaluateWithObject:text]) return nil;
  NSURL *url = [NSURL URLWithString:text];
  if (!url.port.integerValue || url.port.integerValue > 65535) return nil;
  return [NSURL URLWithString:@"/console/" relativeToURL:url].absoluteURL;
}

static BOOL AMCAccountLink(NSURL *url, NSURL *base) {
  return [base.absoluteString hasSuffix:@"/console/"] &&
    [url.absoluteString isEqual:[base.absoluteString stringByAppendingString:@"keep-my-work"]];
}
