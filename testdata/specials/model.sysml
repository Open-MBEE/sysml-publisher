// The sysml-specials-of fixture (MC-36): a nested list of the elements
// that specialize the element the target names. The // notes state what
// each conversion shows; test/specials_test.rb checks them.
//
// The specialization kinds the fixture carries, as the export answers
// them: a definition's :> is a Subclassification, a usage's type is a
// FeatureTyping, a usage's :> is a Subsetting, and a redefinition is a
// Redefinition (its general is the redefined feature). The nesting is
// the chains: SportsCar under Car, and nv under both Car (its type) and
// v (its :>>) — an element that reaches the target through two
// specialists appears under each.
package Model {
	// The Vehicle is what most lists are shown of: Car subclasses it, v
	// is typed by it.
	part def Vehicle;

	// Car's own specialists: SportsCar. On Car's page the item is the
	// page's own element, so it shows as text, not linked (MC-18).
	part def Car :> Vehicle;

	part def SportsCar :> Car;

	// A definition with markup characters, escaped in the lists.
	part def 'x<y' :> Car;

	// fleet's members: v typed by Vehicle; spare subsets v; an unnamed
	// part typed by Car (its item shows Unnamed); nv redefines v and is
	// typed by Car.
	part fleet {
		part v : Vehicle;
		part spare :> v;

		part : Car;

		part nested {
			part nv : Car :>> fleet::v;
		}
	}

	// spare specializes nothing, so its macro line is dropped (MC-12).
	part w {
		rep language "adoc" /*sysml-specials-of::fleet::spare[]*/
	}
}
