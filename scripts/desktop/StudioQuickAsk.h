// A question from any program: a key opens a small field, or the Services menu brings marked text. The words go into the field of a
// new chat. Nothing is sent: the person sees there which AI gets them, and presses Enter.
#import <Carbon/Carbon.h>

static NSString * const AMCQuickKeyChoice = @"window.quick-key";
static NSPanel *AMCQuickPanel;
static NSTextField *AMCQuickField;
static NSString *AMCHeldKey;   // the key that macOS gave to AMC, nil: none
static EventHotKeyRef AMCHotKey;

// Every key is the space bar with these. 0: no key.
static UInt32 AMCKeyModifiers(NSString *key) {
  return [@{@"option-space": @(optionKey), @"control-option-space": @(controlKey | optionKey), @"shift-option-space": @(shiftKey | optionKey)}[key ?: @""] unsignedIntValue];
}

static NSString *AMCSwap(NSString *text, NSString *pattern, NSString *with) {
  NSRegularExpression *find = [NSRegularExpression regularExpressionWithPattern:pattern options:NSRegularExpressionCaseInsensitive error:nil];
  return [find stringByReplacingMatchesInString:text options:0 range:NSMakeRange(0, text.length) withTemplate:with];
}

// Without signs that nobody sees: control characters, marks that turn the direction of the text, and hidden letters. A joiner
// stays where a script needs it (Persian, Hindi) or a picture is made of several, and the picture sign after a picture or a key.
static NSString *AMCCleanWords(NSString *text) {
  NSString *seen = AMCSwap(text ?: @"", @"\\r\\n|[\\r\\u2028\\u2029]", @"\n");
  for (NSString *before = nil; ![seen isEqual:before];) { // a sign can lose the neighbor that it stood for
    before = seen;
    seen = AMCSwap(seen, @"((?<=[\\p{L}\\p{M}&&[^\\p{Latin}\\p{Greek}\\p{Cyrillic}\\p{Han}\\p{Hiragana}\\p{Katakana}\\p{Hangul}\\p{Inherited}]])[\\u200C\\u200D](?=[\\p{L}\\p{M}])"
      "|(?<=[\\p{Extended_Pictographic}\\p{Emoji_Modifier}\\uFE0F])\\u200D(?=\\p{Extended_Pictographic})|(?<=\\p{Extended_Pictographic})\\uFE0F|(?<=[0-9#*])\\uFE0F(?=\\u20E3))"
      "|(?![\\n\\t])[\\p{Cc}\\p{Default_Ignorable_Code_Point}\\uFFF9-\\uFFFB]", @"$1");
  }
  return [seen stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
}
static BOOL AMCFitsQuestion(NSString *words) { return words.length <= 5000; }

static OSStatus AMCKeyPressed(EventHandlerCallRef next, EventRef event, void *app) {
  [(__bridge AMCStudioDelegate *)app askQuickly:nil];
  return noErr;
}

@implementation AMCStudioDelegate (QuickAsk)
// macOS gives the key to one program only. No permission is needed, and AMC hears no other key. Tests never come here.
- (BOOL)takeKey:(UInt32)modifiers {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    EventTypeSpec pressed = {kEventClassKeyboard, kEventHotKeyPressed};
    InstallApplicationEventHandler(AMCKeyPressed, 1, &pressed, (__bridge void *)self, NULL);
  });
  return RegisterEventHotKey(kVK_Space, modifiers, (EventHotKeyID){'AMCq', 1}, GetApplicationEventTarget(), kEventHotKeyExclusive, &AMCHotKey) == noErr;
}
- (void)giveKeyBack {
  if (AMCHotKey) UnregisterEventHotKey(AMCHotKey);
  AMCHotKey = NULL;
}

// Nil when AMC has the key now, or none when none was asked for. Else why not, and the key from before stays.
- (NSString *)holdKey:(NSString *)key {
  NSString *before = AMCHeldKey;
  [self giveKeyBack];
  AMCHeldKey = nil;
  if (!AMCKeyModifiers(key)) return nil;
  if ([self takeKey:AMCKeyModifiers(key)]) { AMCHeldKey = key; return nil; }
  if (before && [self takeKey:AMCKeyModifiers(before)]) AMCHeldKey = before;
  return @"Another program uses this key. Choose another one.";
}

- (void)startQuickAsk {
  [self holdKey:[self.choices stringForKey:AMCQuickKeyChoice]];
  NSApp.servicesProvider = self;
}

- (void)buildQuickPanel {
  // The program below stays in front until the person presses Enter.
  AMCQuickPanel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0, 0, 560, 64)
    styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:YES];
  AMCQuickPanel.title = @"Ask AMC";
  AMCQuickPanel.releasedWhenClosed = NO;
  AMCQuickPanel.level = NSFloatingWindowLevel;
  AMCQuickPanel.hidesOnDeactivate = NO;
  AMCQuickPanel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
  AMCQuickField = [[NSTextField alloc] initWithFrame:NSMakeRect(16, 16, 528, 32)];
  AMCQuickField.font = [NSFont systemFontOfSize:18];
  AMCQuickField.placeholderString = @"Your question goes into a new chat";
  AMCQuickField.accessibilityLabel = @"Your question for a new chat";
  AMCQuickField.cell.scrollable = YES;
  AMCQuickField.delegate = self;
  AMCQuickField.target = self;
  AMCQuickField.action = @selector(takeQuestion:);
  ((NSTextFieldCell *)AMCQuickField.cell).sendsActionOnEndEditing = NO;
  [AMCQuickPanel.contentView addSubview:AMCQuickField];
  [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidResignKeyNotification object:AMCQuickPanel queue:nil
    usingBlock:^(NSNotification *note) { [AMCQuickPanel orderOut:nil]; }];
}

// The key opens the field and closes it. The words stay in it until they stand in a chat. Escape closes it too.
- (void)askQuickly:(id)sender {
  if (self.terminating) return;
  if (!AMCQuickPanel) [self buildQuickPanel];
  if (AMCQuickPanel.visible) { [AMCQuickPanel orderOut:nil]; return; }
  [AMCQuickPanel center];
  [AMCQuickPanel makeKeyAndOrderFront:nil];
  [AMCQuickPanel makeFirstResponder:AMCQuickField];
}
- (BOOL)control:(NSControl *)field textView:(NSTextView *)editor doCommandBySelector:(SEL)command {
  if (field != AMCQuickField || command != @selector(cancelOperation:)) return NO;
  [AMCQuickPanel orderOut:nil];
  return YES;
}
- (void)takeQuestion:(NSTextField *)field { if ([self putIntoNewChat:field.stringValue]) [AMCQuickPanel orderOut:nil]; }

// "Ask AMC" in the Services menu of another program (NSServices in the Info.plist).
- (void)askAMC:(NSPasteboard *)board userData:(NSString *)data error:(NSString **)error {
  NSString *text = [board stringForType:NSPasteboardTypeString];
  dispatch_async(dispatch_get_main_queue(), ^{ [self putIntoNewChat:text]; }); // the other program does not wait for the start of AMC
}

- (BOOL)putIntoNewChat:(NSString *)text {
  NSString *words = AMCCleanWords(text), *problem = nil;
  if (!words.length) return NO;
  if (!AMCFitsQuestion(words)) problem = @"That is more than fits into a quick question. Paste it into the chat.";
  else if ([self.mode isEqual:@"demo"]) problem = @"The demo takes no questions. Choose Studio, Open My Workspace first.";
  [self openAMC:nil];
  if (problem) { [self tell:@"Nothing went into a chat" detail:problem]; return NO; }
  [self goTo:@"chat?chat=new" words:words];
  return YES;
}

// The new chat stands there now. desktopFill (menu.js) waits until its field does too.
- (void)putWaitingWords {
  NSString *words = AMCWaitingWords;
  if (!words) return;
  BOOL late = AMCWaitingSince.timeIntervalSinceNow < -600; // nobody expects them any more
  if (!late && ![self.webView.URL.query isEqual:@"chat=new"]) return;
  AMCWaitingWords = nil;
  if (late) return;
  [self runScript:@"return desktopFill(expected,words);" with:@{@"words": words} done:^(id put) {
    // A half question that waits in the small field stays when other words went in.
    if ([put isEqual:@YES]) { if ([AMCCleanWords(AMCQuickField.stringValue) isEqual:words]) AMCQuickField.stringValue = @""; }
    else [self tell:@"AMC could not put the words into a chat" detail:@"Look whether a new chat opens and an AI is connected. Then ask again."];
  }];
}
@end
