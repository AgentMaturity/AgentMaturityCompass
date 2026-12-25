#import <Cocoa/Cocoa.h>

static NSSize AMCFirstSize(NSSize visible) {
  return NSMakeSize(MIN(1280, visible.width), MIN(820, visible.height));
}

static BOOL AMCAskBeforeQuit(NSInteger choice, NSNumber *working) {
  return choice != 2 && (choice != 1 || !working || working.integerValue != 0);
}

static BOOL AMCBrowserLink(NSURL *url) {
  if (![@[@"http", @"https", @"mailto"] containsObject:url.scheme.lowercaseString ?: @""] ||
      url.user || url.password || (!url.host.length && ![url.scheme isEqual:@"mailto"])) return NO;
  for (NSString *part in @[url.fragment ?: @"", url.query ?: @""]) {
    NSString *decoded = part.stringByRemovingPercentEncoding ?: part;
    if ([decoded rangeOfString:@"(^|[?&#;])(owner|start)=" options:NSRegularExpressionSearch].location != NSNotFound) return NO;
  }
  return YES;
}

static BOOL AMCFollowLink(BOOL localMainFrame, BOOL activated, NSString *method, BOOL download) {
  return localMainFrame && activated && [method isEqual:@"GET"] && !download;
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
