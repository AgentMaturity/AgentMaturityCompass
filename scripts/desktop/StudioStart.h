#import <Cocoa/Cocoa.h>

// The launcher waits on its private stdin until the owner decides in this window.
static void AMCReviewUpdate(NSWindow *window, NSString *value, NSPipe *answer) {
  NSArray<NSString *> *fields = [value componentsSeparatedByString:@"|"];
  if (fields.count != 2) { [answer.fileHandleForWriting closeFile]; return; }
  NSAlert *question = [[NSAlert alloc] init];
  question.messageText = fields[0];
  question.informativeText = @"Use the earlier AMC in your workspace to make the copy.";
  NSTextField *command = [NSTextField wrappingLabelWithString:fields[1]];
  command.selectable = YES;
  command.font = [NSFont monospacedSystemFontOfSize:12 weight:NSFontWeightRegular];
  command.frame = NSMakeRect(0, 0, 420, 56);
  question.accessoryView = command;
  [question addButtonWithTitle:@"Back"];
  [question addButtonWithTitle:@"Go on"];
  [question beginSheetModalForWindow:window completionHandler:^(NSModalResponse choice) {
    NSData *reply = [(choice == NSAlertSecondButtonReturn ? @"Go on\n" : @"Back\n") dataUsingEncoding:NSUTF8StringEncoding];
    [answer.fileHandleForWriting writeData:reply error:nil];
    [answer.fileHandleForWriting closeFile];
  }];
}

// day-one.js lights the 32 marks at five milestones. Never advance on elapsed time.
static NSInteger AMCTicks(NSString *step) {
  NSArray *steps = @[@"Checking AMC on this computer", @"Making your workspace", @"Preparing your seal",
                     @"Starting the record book", @"Opening your workspace"];
  NSUInteger index = [steps indexOfObject:step];
  return index == NSNotFound ? 0 : lround(32.0 * (index+1) / steps.count);
}

// Keep the detailed diagnostics in the launcher log. Only offer actions that can help here.
static NSArray<NSString *> *AMCProblem(NSString *message) {
  // A folder that a person chose. Its name can hold every word below, so these come first.
  if ([message hasPrefix:@"The app does not have the passphrase of this folder"]) return @[message, @"Retry"];
  if ([message hasPrefix:@"This folder "] || [message hasPrefix:@"AMC needs a folder of its own"] ||
      [message hasPrefix:@"AMC cannot write to this folder"]) return @[message, @"Open My Workspace"];
  if ([message hasPrefix:@"AMC needs Node.js"] || [message hasPrefix:@"AMC needs npm"])
    return @[[[message componentsSeparatedByString:@","] firstObject], @"Get Node.js"];
  if ([message containsString:@"incomplete"] || [message containsString:@"intact copy"] ||
      [message containsString:@"Download the app"] || [message containsString:@"verify this preview"] ||
      [message containsString:@"original location"] || [message hasPrefix:@"Could not run"])
    return @[@"AMC could not check its files. Download a fresh copy of the app.", @"Get AMC"];
  if ([message hasPrefix:@"Installing AMC"])
    return @[@"AMC could not finish installing. Check your internet connection and try again.", @"Retry"];
  if ([message containsString:@"uses port "])
    return @[[message stringByReplacingOccurrencesOfString:@"AMC Studio" withString:@"copy of AMC"], @"Retry"];
  if ([message containsString:@"previous preview"])
    return @[@"Another copy of AMC is running. Stop it before opening this copy.", @"Retry"];
  if ([message containsString:@"still stopping"])
    return @[@"AMC is still stopping. Wait for it to close and try again.", @"Retry"];
  if ([message hasPrefix:@"AMC did not finish starting"])
    return @[@"AMC took too long to start. Try again or open the log to see where it stopped.", @"Retry"];
  if ([message containsString:@"running workspace"] || [message containsString:@"which program"] ||
      [message containsString:@"address changed"])
    return @[@"AMC could not check which app opened your workspace. Quit AMC and open it again.", @"Quit AMC"];
  if ([message containsString:@"other files"])
    return @[@"AMC found other files where your workspace should be. Check this folder before starting again.", @"Show Workspace"];
  if ([message containsString:@"Restore"] || [message containsString:@"does not match your trusted recorder"] ||
      [message containsString:@"verify the new recorder"])
    return @[@"AMC could not match your records to this account. Restore the original workspace and its Keychain entries together.", @"Show Workspace"];
  if ([message containsString:@"amc-console for"])
    return @[@"AMC could not sign you in. Update the amc-console password for this workspace in Keychain Access.", @"Open Keychain Access"];
  if ([message hasPrefix:@"Your workspace has a vault"])
    return @[@"Keychain has no password for this workspace. Open the log for the steps to save it again.", @"Show Logs"];
  if ([message localizedCaseInsensitiveContainsString:@"keychain"])
    return @[@"AMC could not use your saved keys. Unlock your login keychain and try again.", @"Open Keychain Access"];
  if ([message containsString:@"save this preview"] || [message containsString:@"create the workspace"])
    return @[@"AMC could not save its files. Check the free space and folder permissions on this Mac.", @"Retry"];
  if ([message hasPrefix:@"AMC could not start"] || [message containsString:@"create your owner"])
    return @[@"AMC could not finish starting. Open the log to see where it stopped.", @"Show Logs"];
  return @[message, @"Retry"];
}

static NSColor *AMCRGB(unsigned rgb) {
  return [NSColor colorWithSRGBRed:(rgb >> 16)/255.0 green:((rgb >> 8)&255)/255.0 blue:(rgb&255)/255.0 alpha:1];
}
static BOOL AMCDark(NSAppearance *appearance) {
  return [[appearance bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]]
          isEqual:NSAppearanceNameDarkAqua];
}
static NSColor *AMCGround(void) {
  return [NSColor colorWithName:nil dynamicProvider:^NSColor *(NSAppearance *appearance) {
    return AMCRGB(AMCDark(appearance) ? 0x060807 : 0xe6ebe8);
  }];
}

@interface AMCStartPanel : NSView
@property NSInteger ticks;
@property BOOL problem;
@end
@implementation AMCStartPanel
- (BOOL)isFlipped { return YES; }
- (void)viewDidChangeEffectiveAppearance {
  [super viewDidChangeEffectiveAppearance];
  self.needsDisplay = YES;
}
- (void)drawRect:(NSRect)dirty {
  BOOL dark = AMCDark(self.effectiveAppearance);
  [AMCGround() setFill];
  NSRectFill(self.bounds);
  CGFloat size = MIN(480, self.bounds.size.height * .52);
  CGFloat center = NSMidY(self.bounds) - 88;
  NSColor *green = AMCRGB(dark ? 0x4aef79 : 0x118a3f);
  NSGradient *sky = [[NSGradient alloc] initWithStartingColor:[green colorWithAlphaComponent:.05 + .003*self.ticks]
                                                 endingColor:[green colorWithAlphaComponent:0]];
  [sky drawFromCenter:NSMakePoint(NSMidX(self.bounds), center) radius:0
             toCenter:NSMakePoint(NSMidX(self.bounds), center) radius:size options:0];
  NSAffineTransform *map = [NSAffineTransform transform];
  [map translateXBy:NSMidX(self.bounds) yBy:center];
  [map scaleBy:size/372];
  [map concat];
  NSBezierPath *face = [NSBezierPath bezierPathWithOvalInRect:NSMakeRect(-181,-181,362,362)];
  NSColor *floor = AMCRGB(dark ? 0x050706 : 0xdfe7e2);
  NSGradient *dial = [[NSGradient alloc] initWithColors:@[AMCRGB(dark ? 0x1c2420 : 0xffffff),
    AMCRGB(dark ? 0x0c100e : 0xf7faf8), floor]];
  [dial drawInBezierPath:face relativeCenterPosition:NSMakePoint(0,-.44)];
  [[NSColor.labelColor colorWithAlphaComponent:.22] setStroke];
  face.lineWidth = 3;
  [face stroke];
  for (int r = 82; r <= 126; r += 44) {
    [[NSColor.labelColor colorWithAlphaComponent:.09] setStroke];
    [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(-r,-r,r*2,r*2)] stroke];
  }
  // dial.js, one quarter of eight ticks at a time. No continuous motion.
  for (int i = 0; i < 32; ++i) {
    CGFloat a = ((i/8)*90 + 8 + (i%8)*74.0/7)*M_PI/180;
    int start = i%8 ? 150 : 144, end = i%8 ? 168 : 170;
    NSBezierPath *tick = [NSBezierPath bezierPath];
    [tick moveToPoint:NSMakePoint(start*sin(a),-start*cos(a))];
    [tick lineToPoint:NSMakePoint(end*sin(a),-end*cos(a))];
    tick.lineWidth = i < self.ticks ? 5 : 2;
    tick.lineCapStyle = NSLineCapStyleRound;
    [[NSColor.labelColor colorWithAlphaComponent:i < self.ticks ? .92 : .25] setStroke];
    [tick stroke];
  }
  NSInteger i = self.ticks;
  if (!self.problem && i && i < 32 && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
    NSAffineTransform *rotation = [NSAffineTransform transform];
    [rotation rotateByDegrees:(i/8)*90 + 8 + (i%8)*74.0/7];
    [rotation concat];
  }
  for (int side = -1; side <= 1; side += 2) {
    NSBezierPath *half = [NSBezierPath bezierPath];
    [half moveToPoint:NSMakePoint(0,-130)];
    [half lineToPoint:NSMakePoint(side*32,56)];
    [half lineToPoint:NSMakePoint(0,32)];
    [half closePath];
    if (side < 0) {
      [AMCRGB(dark ? 0xffffff : 0x0f1612) setFill];
      [half fill];
    } else {
      NSGradient *needle = [[NSGradient alloc] initWithStartingColor:AMCRGB(0x7ff5a4)
                                                        endingColor:AMCRGB(dark ? 0x19a34a : 0x0c7a36)];
      [needle drawInBezierPath:half angle:90];
    }
  }
  [floor setFill];
  [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(-4.5,-4.5,9,9)] fill];
}
@end
