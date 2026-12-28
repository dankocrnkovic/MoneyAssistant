// Check of the built macOS app (.github/workflows/macos.yml): an Objective-C exception that
// macOS raises while it handles an event must not close the app (src-tauri/src/crash.rs).
// Loaded into the app with DYLD_INSERT_LIBRARIES: raises one exception inside
// -[NSApplication sendEvent:], as macOS 27 does, and writes what happened to $MONEY_CHECK_LOG.
#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>

static const short kSubtype = 7327;
static IMP original;

static void note(const char *text) {
  FILE *f = fopen(getenv("MONEY_CHECK_LOG"), "a");
  if (f) { fprintf(f, "%s\n", text); fclose(f); }
}

static void sendEvent(id self, SEL cmd, NSEvent *event) {
  if (event.type == NSEventTypeApplicationDefined && event.subtype == kSubtype) {
    note("raised");
    [NSException raise:@"MoneyCheck" format:@"raised inside sendEvent:"];
  }
  ((void (*)(id, SEL, NSEvent *))original)(self, cmd, event);
}

__attribute__((constructor)) static void start(void) {
  if (!getenv("MONEY_CHECK_LOG")) return;
  Method m = class_getInstanceMethod(NSApplication.class, @selector(sendEvent:));
  original = method_setImplementation(m, (IMP)sendEvent);
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 8 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    note(NSStringFromClass([NSApp class]).UTF8String);
    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0
        timestamp:0 windowNumber:0 context:nil subtype:kSubtype data1:0 data2:0] atStart:NO];
  });
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 14 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ note("still running"); });
}
