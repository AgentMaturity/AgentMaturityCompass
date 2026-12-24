// A link that opens AMC at one place: amc://chat/new, amc://chat/<number>, amc://chat/<agent>/<number>, amc://approvals, amc://evidence, amc://settings.
// AMC Preview has a name of its own, so the two never take the links of each other.
#ifdef AMC_PREVIEW
static NSString * const AMCLinkScheme = @"amc-preview";
#else
static NSString * const AMCLinkScheme = @"amc";
#endif
static NSArray<NSURL *> *AMCLastLinks;

// The page, and the words when the link brings some. Nil for everything that is not on this list: a link chooses no folder, no AI and no
// rule, and it never says yes.
static NSDictionary<NSString *, NSString *> *AMCLinkPlace(NSURL *url) {
  NSURLComponents *link = url ? [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO] : nil;
  if (![link.scheme.lowercaseString isEqual:AMCLinkScheme] || link.user || link.password || link.port || link.fragment) return nil;
  NSString *place = [link.percentEncodedHost stringByAppendingString:link.percentEncodedPath ?: @""];
  if (link.query) {
    NSURLQueryItem *text = link.queryItems.firstObject;
    // Empty lines and rows of spaces would push words out of the sight of the person who is asked (questionAbout:).
    NSString *words = AMCSwap(AMCSwap(AMCCleanWords(text.value), @"[\\s\\u2800&&[^\\n]]{40,}", @"    "), @"(?:[\\s\\u2800&&[^\\n]]*\\n){3,}", @"\n\n");
    if (![place isEqual:@"chat/new"] || link.queryItems.count != 1 || ![text.name isEqual:@"text"] || !words.length || !AMCFitsQuestion(words)) return nil;
    return @{@"page": @"chat?chat=new", @"words": words};
  }
  if ([place isEqual:@"chat/new"]) return @{@"page": @"chat?chat=new"};
  if ([@[@"approvals", @"evidence", @"settings"] containsObject:place]) return @{@"page": place};
  NSArray<NSString *> *parts = [place componentsSeparatedByString:@"/"];
  NSString *chat = ![parts[0] isEqual:@"chat"] ? nil : parts.count == 2 ? [@"chat?chat=" stringByAppendingString:parts[1]] :
    parts.count == 3 ? [NSString stringWithFormat:@"chat?agent=%@&chat=%@", parts[1], parts[2]] : nil;
  return chat && AMCKnownPage(chat) ? @{@"page": chat} : nil;
}

@implementation AMCStudioDelegate (Links)
// Links and case files. The last one counts. It waits until macOS is done with the start of the app, and a question about it does not stop that start.
- (void)application:(NSApplication *)application openURLs:(NSArray<NSURL *> *)links {
  AMCLastLinks = links;
  [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(followLink) object:nil];
  [self performSelector:@selector(followLink) withObject:nil afterDelay:0];
}

- (void)followLink {
  NSURL *link = AMCLastLinks.lastObject;
  NSDictionary *place = AMCLinkPlace(link);
  [self openAMC:nil];
  if (link.isFileURL) { [self openCaseFiles:AMCLastLinks]; return; }
  if (!place) {
    [self tell:@"AMC does not know this link." detail:@"A link can open a chat, Approvals, Evidence, Settings, or a new chat with up to 5,000 characters in it."];
  } else if ([self.mode isEqual:@"demo"]) {
    [self tell:@"The demo opens no links." detail:@"Choose Studio, Open My Workspace. Then open the link again."];
  } else if (!place[@"words"]) {
    [self goTo:place[@"page"]];
  } else if ([self mayPutIn:place[@"words"]]) {
    [self putIntoNewChat:place[@"words"]];
  }
}

// Somebody else wrote these words, so the person reads all of them first. Return alone puts nothing in, and Escape means no.
- (NSAlert *)questionAbout:(NSString *)words {
  NSAlert *alert = [NSAlert new];
  alert.messageText = @"Another program wants to put these words into a new chat. Nothing is sent.";
  NSUInteger lines = [words componentsSeparatedByString:@"\n"].count;
  alert.informativeText = [NSString localizedStringWithFormat:@"%lu %@, %lu characters. Scroll to read all of them.", lines, lines == 1 ? @"line" : @"lines", words.length];
  [alert addButtonWithTitle:@"Cancel"];
  [alert addButtonWithTitle:@"Put Them In"];
  NSScrollView *scroll = [NSTextView scrollableTextView];
  scroll.frame = NSMakeRect(0, 0, 420, 180);
  scroll.borderType = NSBezelBorder;
  scroll.scrollerStyle = NSScrollerStyleLegacy; // the bar is there when there is more, whatever the person chose for macOS
  NSTextView *text = scroll.documentView;
  text.string = words;
  text.editable = NO;
  text.font = [NSFont systemFontOfSize:NSFont.systemFontSize];
  text.accessibilityLabel = @"The words of the link";
  alert.accessoryView = scroll;
  return alert;
}
- (BOOL)mayPutIn:(NSString *)words { return [[self questionAbout:words] runModal] == NSAlertSecondButtonReturn; }
@end
