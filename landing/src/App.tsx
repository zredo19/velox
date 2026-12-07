import { useCallback, useEffect, useState } from "react";
import { EndSection } from "./components/EndSection";
import { FooterSection } from "./components/FooterSection";
import { Header } from "./components/Header";
import { HeroSection } from "./components/HeroSection";
import { ModuleDetailModal } from "./components/ModuleDetailModal";
import { ModulesSection } from "./components/ModulesSection";
import { PortalSection } from "./components/PortalSection";
import { Preloader } from "./components/Preloader";
import { ReelSection } from "./components/ReelSection";
import { ScrollIndicator } from "./components/ScrollIndicator";
import { ScrollNavStrip } from "./components/ScrollNavStrip";
import { WebGLCanvas } from "./components/WebGLCanvas";
import type { ModuleDetailSpec } from "./data/veloxContent";
import type { SectionId } from "./engine/contracts";
import { flowAudio } from "./engine/flowAudio";
import { scrollStore } from "./engine/scrollStore";

export function App() {
  const [webglFallback, setWebglFallback] = useState(false);
  const [heroEntered, setHeroEntered] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );
  const [selectedModule, setSelectedModule] = useState<ModuleDetailSpec | null>(null);

  useEffect(() => {
    const cleanupScroll = scrollStore.init();
    return () => {
      cleanupScroll();
      flowAudio.dispose();
    };
  }, []);

  const makeSectionRef = useCallback(
    (id: SectionId) => (el: HTMLElement | null) => {
      scrollStore.registerSection(id, el);
    },
    [],
  );

  const heroRef = useCallback((el: HTMLElement | null) => makeSectionRef("hero")(el), [makeSectionRef]);
  const reelRef = useCallback((el: HTMLElement | null) => makeSectionRef("reel")(el), [makeSectionRef]);
  const modulesRef = useCallback(
    (el: HTMLElement | null) => makeSectionRef("modules")(el),
    [makeSectionRef],
  );
  const portalRef = useCallback(
    (el: HTMLElement | null) => makeSectionRef("portal")(el),
    [makeSectionRef],
  );
  const endRef = useCallback((el: HTMLElement | null) => makeSectionRef("end")(el), [makeSectionRef]);
  const footerRef = useCallback(
    (el: HTMLElement | null) => makeSectionRef("footer")(el),
    [makeSectionRef],
  );
  const scrollNavRef = useCallback(
    (el: HTMLElement | null) => makeSectionRef("scrollNav")(el),
    [makeSectionRef],
  );

  const handleFallback = useCallback(() => {
    setWebglFallback(true);
  }, []);

  const handlePreloaderComplete = useCallback(() => {
    setHeroEntered(true);
  }, []);

  const handleCloseModal = useCallback(() => {
    setSelectedModule(null);
  }, []);

  return (
    <>
      <a href="#velox-ui" className="velox-skip-link">
        Skip to content
      </a>

      <Preloader onComplete={handlePreloaderComplete} />

      <WebGLCanvas onFallback={handleFallback} />

      <Header />
      <ScrollIndicator />

      <main id="velox-ui">
        <HeroSection
          sectionRef={heroRef}
          webglFallback={webglFallback}
          entered={heroEntered}
        />

        <ReelSection sectionRef={reelRef} webglFallback={webglFallback} />

        <ModulesSection
          sectionRef={modulesRef}
          webglFallback={webglFallback}
          onSelectModule={setSelectedModule}
        />

        <PortalSection sectionRef={portalRef} webglFallback={webglFallback} />

        <EndSection sectionRef={endRef} />

        <FooterSection sectionRef={footerRef} />

        <ScrollNavStrip sectionRef={scrollNavRef} />
      </main>

      <ModuleDetailModal module={selectedModule} onClose={handleCloseModal} />
    </>
  );
}

export default App;
