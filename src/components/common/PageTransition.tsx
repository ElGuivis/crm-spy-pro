import { MotionConfig, motion } from "framer-motion";
import { ReactNode } from "react";
import { useLocation } from "react-router-dom";

// Troca de tela: aparece e sobe 6 px em 200 ms, na curva padrão do app (--ease-standard).
const pageVariants = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
};

const pageTransition = {
  type: "tween" as const,
  ease: [0.2, 0, 0, 1] as [number, number, number, number],
  duration: 0.2,
};

interface PageTransitionProps {
  children: ReactNode;
  className?: string;
}

/**
 * Também liga o "reduzir movimento" do aparelho para tudo que usa framer-motion dentro das telas
 * (MotionConfig reducedMotion="user": tira deslocamentos e mantém só o esmaecer).
 */
export function PageTransition({ children, className }: PageTransitionProps) {
  const location = useLocation();

  return (
    <MotionConfig reducedMotion="user">
      <motion.div
        key={location.pathname}
        initial="initial"
        animate="animate"
        variants={pageVariants}
        transition={pageTransition}
        className={className}
      >
        {children}
      </motion.div>
    </MotionConfig>
  );
}
