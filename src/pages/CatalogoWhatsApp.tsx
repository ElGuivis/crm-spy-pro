import { useNavigate, useParams } from "react-router-dom";
import { CatalogoIntegrationSelector } from "@/components/catalogo/CatalogoIntegrationSelector";
import { CatalogoContent } from "@/components/catalogo/CatalogoContent";

/**
 * A loja escolhida fica na URL (/catalogo-whatsapp/:integrationId). Antes ficava num estado local e a URL
 * não mudava: a seta "voltar" (e o voltar do celular) levava para o mesmo endereço e a tela não saía do catálogo.
 */
export default function CatalogoWhatsApp() {
  const { integrationId } = useParams();
  const navigate = useNavigate();

  if (!integrationId) {
    return <CatalogoIntegrationSelector onSelectIntegration={(id) => navigate(`/catalogo-whatsapp/${id}`)} />;
  }

  // key: trocar de loja zera filtros e seleção (os produtos são outros)
  return <CatalogoContent key={integrationId} integrationId={integrationId} />;
}
