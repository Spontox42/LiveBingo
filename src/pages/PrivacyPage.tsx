import { ArrowLeft, Ban, Clock, Database, Mail, ShieldCheck } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { getAppVersion } from '../lib/preferences.ts';

const CONTACT_EMAIL = (import.meta.env.VITE_CONTACT_EMAIL as string | undefined)?.trim() || '';

export function PrivacyPage() {
  const navigate = useNavigate();
  const appVersion = getAppVersion();

  const handleBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate('/');
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] dark:bg-slate-950 text-slate-900 dark:text-slate-100 safe-bottom">
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 safe-top">
        <div className="max-w-3xl mx-auto h-14 px-3 sm:px-6 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleBack}
            className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            Retour
          </button>

          <Link
            to="/"
            className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap"
          >
            Bingo Live
          </Link>
        </div>
      </header>

      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6">
        <div className="space-y-2">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Confidentialité et règles
          </h1>
          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 leading-relaxed">
            Bingo Live fonctionne sans compte utilisateur. Cette page explique quelles données sont
            conservées, où elles sont stockées et quelles règles s’appliquent aux salles publiques
            ou privées.
          </p>
        </div>

        {/* 1. Données gardées & Google Drive de l'organisateur */}
        <section
          aria-labelledby="privacy-data-heading"
          className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-3"
        >
          <div className="flex items-center gap-2.5">
            <Database className="w-5 h-5 text-[#1D4ED8] shrink-0" />
            <h2
              id="privacy-data-heading"
              className="text-lg font-bold text-slate-900 dark:text-slate-100"
            >
              Données conservées et stockage
            </h2>
          </div>

          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            L’état de chaque salle (titre, description, cases, manches, réglages, liste des pseudos,
            couleurs choisies, validations horodatées et journal d’activité) est enregistré dans un
            fichier JSON sur le <strong>Google Drive de l’organisateur</strong> via le serveur de
            l’application.
          </p>

          <ul className="list-disc pl-5 space-y-1.5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            <li>
              <strong>Aucun compte joueur :</strong> ni adresse e-mail, ni numéro de téléphone, ni
              connexion Google ne sont demandés aux joueurs.
            </li>
            <li>
              <strong>Accès serveur uniquement :</strong> ni votre navigateur ni l’application Android
              n’accèdent directement au Google Drive. Aucun jeton OAuth2 ni identifiant de dossier
              Google Drive n’est transmis aux appareils des joueurs.
            </li>
            <li>
              <strong>Stockage local sur votre appareil :</strong> votre identifiant aléatoire de
              joueur, votre secret de session, votre pseudo, votre couleur et vos préférences
              d’affichage (thème, taille de texte, sons, mode daltonien) sont gardés localement dans
              l’appareil. Vous pouvez tout effacer à tout moment dans{' '}
              <strong>Réglages &rarr; Quitter la salle et effacer mes données</strong>.
            </li>
            <li>
              <strong>Clé administrateur et mot de passe :</strong> la clé administrateur et le mot
              de passe éventuel d’une salle ne sont jamais enregistrés en clair ; seules leurs
              empreintes cryptographiques sont conservées côté serveur.
            </li>
          </ul>
        </section>

        {/* 2. Durée de conservation */}
        <section
          aria-labelledby="privacy-retention-heading"
          className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-3"
        >
          <div className="flex items-center gap-2.5">
            <Clock className="w-5 h-5 text-[#1D4ED8] shrink-0" />
            <h2
              id="privacy-retention-heading"
              className="text-lg font-bold text-slate-900 dark:text-slate-100"
            >
              Durée de conservation
            </h2>
          </div>

          <ul className="list-disc pl-5 space-y-1.5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            <li>
              <strong>Salles inactives :</strong> les salles sans activité depuis{' '}
              <strong>30 jours</strong> sont automatiquement supprimées (placées dans la corbeille
              Google Drive ou effacées définitivement selon la configuration du serveur).
            </li>
            <li>
              <strong>Réactions et présence :</strong> les réactions emoji sont purement éphémères
              (jamais enregistrées sur Google Drive). Les signaux de présence en ligne restent en
              mémoire pendant la partie.
            </li>
            <li>
              <strong>Données locales :</strong> conservées sur votre appareil jusqu’à ce que vous
              cliquiez sur « Quitter la salle et effacer mes données » ou vidiez les données du site
              / de l’application.
            </li>
          </ul>
        </section>

        {/* 3. Contenus interdits & règles d'utilisation */}
        <section
          aria-labelledby="privacy-rules-heading"
          className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-3"
        >
          <div className="flex items-center gap-2.5">
            <Ban className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0" />
            <h2
              id="privacy-rules-heading"
              className="text-lg font-bold text-slate-900 dark:text-slate-100"
            >
              Contenus interdits et modération
            </h2>
          </div>

          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            En créant ou en rejoignant une salle, chaque participant s’engage à respecter les règles
            suivantes dans les titres, descriptions, textes de cases et pseudos :
          </p>

          <ul className="list-disc pl-5 space-y-1.5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            <li>
              Aucun contenu illégal, haineux, discriminatoire, harcelant, violent ou portant atteinte
              à la dignité des personnes.
            </li>
            <li>
              Aucune publication de données personnelles sensibles d’autrui sans consentement (nom
              complet, adresse postale, numéro de téléphone, identifiants, informations médicales ou
              bancaires).
            </li>
            <li>
              Aucun lien malveillant, spam automatisé ou tentative de perturbation du serveur (des
              limites de débit automatiques protègent les salles).
            </li>
          </ul>

          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-3.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              L’administrateur de chaque salle peut à tout moment protéger sa salle par mot de passe,
              renommer ou exclure un joueur (en conservant ou retirant ses cases), modifier le texte
              des cases et activer l’accord préalable avant validation.
            </span>
          </div>
        </section>

        {/* 4. Contact */}
        <section
          aria-labelledby="privacy-contact-heading"
          className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-3"
        >
          <div className="flex items-center gap-2.5">
            <Mail className="w-5 h-5 text-[#1D4ED8] shrink-0" />
            <h2
              id="privacy-contact-heading"
              className="text-lg font-bold text-slate-900 dark:text-slate-100"
            >
              Contact et signalement
            </h2>
          </div>

          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            Pour demander la suppression anticipée d’une salle, signaler un contenu abusif ou poser
            une question sur le traitement des données :
          </p>

          {CONTACT_EMAIL ? (
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              Contact organisateur :{' '}
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="text-[#1D4ED8] dark:text-blue-400 underline underline-offset-2"
              >
                {CONTACT_EMAIL}
              </a>
            </p>
          ) : (
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Adressez-vous directement à l’organisateur de votre partie (qui héberge le fichier de la
              salle sur son Google Drive) ou à l’administrateur de cette instance Bingo Live.
            </p>
          )}
        </section>

        <footer className="pt-2 pb-6 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span>
            Bingo Live v{appVersion} · Protocole v{PROTOCOL_VERSION}
          </span>
          <Link
            to="/"
            className="text-[#1D4ED8] dark:text-blue-400 font-semibold hover:underline"
          >
            Retour à l’accueil
          </Link>
        </footer>
      </main>
    </div>
  );
}
